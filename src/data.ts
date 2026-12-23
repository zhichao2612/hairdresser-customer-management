import { customerCache, type CachedCustomer, type PendingTransaction } from "./db";
import { validateTextBackup, type TextBackup } from "./backup";
import { supabase } from "./supabase";
import { appointmentStatuses } from "./types";
import type { Appointment, AppointmentStatus, Customer, FollowUpHistory, LedgerKind, MemberCharge, MemberRecharge, NewAppointment, NewCustomer, NewGuestAppointment, NewServiceRecord, PaymentMethod, ReminderServiceRecord, ServiceRecord } from "./types";

const MEDIA_BUCKET = "customer-media";

export async function exportTextBackup(): Promise<TextBackup> {
  if (!supabase || !navigator.onLine) throw new Error("需要联网并登录后才能导出备份。");
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录。");
  const userId = userData.user.id;
  const pending = await customerCache.pendingTransactions.where("user_id").equals(userId).count();
  if (pending) throw new Error("存在尚待核对的会员交易，请先核对交易结果，再导出备份。");
  const { data, error } = await supabase.rpc("export_text_backup");
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883") throw new Error("数据库尚未安装 0009 备份更新。");
    throw new Error(`读取备份失败：${error.message}`);
  }
  return validateTextBackup(data, userId).backup;
}

export async function restoreTextBackup(backup: TextBackup, expectedUserId: string): Promise<void> {
  if (!supabase || !navigator.onLine) throw new Error("需要联网并登录后才能恢复备份。");
  const client = supabase;
  const { summary } = validateTextBackup(backup);
  if (summary.inconsistentBalances) throw new Error("备份余额与流水不一致，请先人工核对，不能自动恢复。");
  if (Object.values(summary.counts).every((count) => count === 0)) throw new Error("空备份没有可恢复的数据。");
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录。");
  if (userData.user.id !== expectedUserId) throw new Error("登录账号已改变，请刷新页面并重新核对目标账号。");
  const pending = await customerCache.pendingTransactions.where("user_id").equals(userData.user.id).count();
  if (pending) throw new Error("存在尚待核对的会员交易，请先核对交易结果。");
  const callRestore = async () => await client.rpc("restore_text_backup", { p_backup: backup, p_expected_user_id: expectedUserId });
  const { data, error } = await callRestore().catch(() => {
    throw new Error("恢复结果未确认，请先刷新并核对当前账号，切勿直接重复恢复。");
  });
  if (error) {
    if (error.code === "PGRST202" || error.code === "42883") throw new Error("数据库尚未安装 0010 恢复更新。");
    if (error.message.includes("Restore requires an empty account")) throw new Error("当前账号已有数据，不能覆盖或合并恢复。");
    throw new Error(`恢复结果未确认，请先刷新并核对当前账号，切勿直接重复恢复。${error.message}`);
  }
  if (!data || data.restored !== true || !data.counts
    || Object.entries(summary.counts).some(([name, count]) => data.counts[name] !== count)) {
    throw new Error("服务器未确认完整恢复，请先刷新并核对当前账号，切勿直接重复恢复。");
  }
}

export interface CustomerMedia {
  name: string;
  kind: "image" | "video";
}

async function mediaUserId(): Promise<string> {
  if (!supabase || !navigator.onLine) throw new Error("需要联网后才能使用照片和视频。");
  const { data, error } = await supabase.auth.getUser();
  if (error || !data.user) throw new Error("登录状态已失效，请重新登录。");
  return data.user.id;
}

export async function listCustomerMedia(customerId: string): Promise<CustomerMedia[]> {
  const userId = await mediaUserId();
  if (!supabase) throw new Error("媒体服务未配置。");
  const result: CustomerMedia[] = [];
  let offset = 0;
  while (true) {
    const { data, error } = await supabase.storage.from(MEDIA_BUCKET)
      .list(`${userId}/${customerId}`, { limit: 100, offset, sortBy: { column: "name", order: "desc" } });
    if (error) {
      if (/bucket not found/i.test(error.message)) throw new Error("媒体存储尚未启用，暂无可查看的云端文件。");
      throw new Error(`读取照片和视频失败：${error.message}`);
    }
    if (!data) throw new Error("服务器未返回完整媒体列表。");
    for (const item of data) {
      if (!item.id || !/^\d{4}-\d{2}-\d{2}_(image|video)_[0-9a-f-]+$/i.test(item.name)) {
        throw new Error("媒体列表包含无法识别的记录，请联系支持人员核对。");
      }
      result.push({ name: item.name, kind: item.name.includes("_image_") ? "image" : "video" });
    }
    if (data.length < 100) return result;
    offset += data.length;
  }
}

export async function getCustomerMediaUrl(customerId: string, media: CustomerMedia): Promise<string> {
  const userId = await mediaUserId();
  if (!supabase) throw new Error("媒体服务未配置。");
  const { data, error } = await supabase.storage.from(MEDIA_BUCKET).createSignedUrl(`${userId}/${customerId}/${media.name}`, 300);
  if (error || !data?.signedUrl) throw new Error(`无法打开媒体：${error?.message ?? "服务器未返回访问链接"}`);
  return data.signedUrl;
}

async function loadAllById<T extends { id: string }>(
  fetchPage: (afterId: string | null) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>
): Promise<T[]> {
  const records: T[] = [];
  let afterId: string | null = null;
  while (true) {
    const { data, error } = await fetchPage(afterId);
    if (error) throw new Error(error.message);
    if (!data) throw new Error("服务器未返回完整记录。");
    if (data.length === 0) return records;
    for (const record of data) {
      if (typeof record.id !== "string" || (afterId !== null && record.id <= afterId)) {
        throw new Error("记录分页异常，请稍后重试。");
      }
      afterId = record.id;
      records.push(record);
    }
  }
}

export const demoCustomers: Customer[] = [
  {
    id: "demo-01",
    full_name: "林小满",
    wechat_name: "满满",
    wechat_note: "自然卷发",
    phone: null,
    discount_percent: 60,
    balance_cents: 238000,
    last_visit_at: new Date(Date.now() - 3 * 86400000).toISOString(),
    notes: "偏好自然、好打理的卷度。",
    tags: ["烫发", "常客"],
    preference: "法式自然卷",
    important_note: null,
    created_at: new Date(Date.now() - 180 * 86400000).toISOString()
  },
  {
    id: "demo-02",
    full_name: "周晴",
    wechat_name: "晴天",
    wechat_note: null,
    phone: null,
    discount_percent: 70,
    balance_cents: 68000,
    last_visit_at: new Date(Date.now() - 18 * 86400000).toISOString(),
    notes: null,
    tags: ["染发"],
    preference: "低饱和棕色",
    important_note: null,
    created_at: new Date(Date.now() - 120 * 86400000).toISOString()
  },
  {
    id: "demo-03",
    full_name: "陈一诺",
    wechat_name: "诺诺",
    wechat_note: "发量较多",
    phone: null,
    discount_percent: 60,
    balance_cents: 12000,
    last_visit_at: new Date(Date.now() - 47 * 86400000).toISOString(),
    notes: null,
    tags: ["护理", "待回访"],
    preference: "轻盈蓬松",
    important_note: "上次反馈发尾偏干",
    created_at: new Date(Date.now() - 260 * 86400000).toISOString()
  },
  {
    id: "demo-04",
    full_name: "许知夏",
    wechat_name: "夏夏",
    wechat_note: null,
    phone: null,
    discount_percent: 80,
    balance_cents: 0,
    last_visit_at: null,
    notes: "新客，已预约沟通。",
    tags: ["新客"],
    preference: null,
    important_note: null,
    created_at: new Date(Date.now() - 2 * 86400000).toISOString()
  }
];

export async function loadCustomers(): Promise<{ customers: Customer[]; offline: boolean }> {
  if (!supabase) return { customers: demoCustomers, offline: false };
  const client = supabase;
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  const userId = sessionData.session?.user.id;
  if (sessionError || !userId) throw new Error("登录状态已失效，请重新登录。");
  if (navigator.onLine) {
    try {
      const data = await loadAllById<Customer & { user_id: string }>((afterId) => {
        let query = client.from("customers").select("*").eq("user_id", userId).order("id").limit(500);
        if (afterId !== null) query = query.gt("id", afterId);
        return query;
      });
      if (data.some((customer) => customer.user_id !== userId)) {
        throw new Error("服务器返回了不属于当前账号的顾客资料。");
      }
      data.sort((a, b) => b.created_at.localeCompare(a.created_at));
      await customerCache.customers.bulkPut(data.map((customer) => ({
        ...customer,
        cache_key: `${userId}:${customer.id}`
      })) as CachedCustomer[]);
      return { customers: data, offline: false };
    } catch (reason) {
      const cached = await customerCache.customers.where("user_id").equals(userId).toArray();
      if (cached.length > 0) return { customers: cached, offline: true };
      throw new Error(`读取顾客资料失败：${reason instanceof Error ? reason.message : "无法连接服务器"}。`);
    }
  }
  const cached = await customerCache.customers.where("user_id").equals(userId).toArray();
  if (cached.length > 0) return { customers: cached, offline: true };
  throw new Error("暂时无法连接服务器，且本机还没有缓存顾客资料。");
}

export async function createCustomer(input: NewCustomer, openingBalance?: { cents: number; requestId: string }): Promise<Customer> {
  if (!supabase || !navigator.onLine) throw new Error("需要在线连接 Supabase 后才能保存顾客资料。");
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录后再保存。");
  if (openingBalance && (!Number.isSafeInteger(openingBalance.cents) || openingBalance.cents <= 0 || !openingBalance.requestId)) {
    throw new Error("转入余额无效，请重新核对。");
  }
  const { data, error } = openingBalance
    ? await supabase.rpc("create_member_with_opening_balance", {
      p_customer: input, p_opening_balance_cents: openingBalance.cents, p_request_id: openingBalance.requestId
    }).then((result) => result, () => {
      throw new Error("保存结果未确认，请保持资料不变重试；关闭表单后请先查看顾客列表核对，避免重复添加。");
    })
    : await supabase.from("customers").insert({ ...input, user_id: userData.user.id }).select("*").single();
  if (error) {
    if (openingBalance && ["PGRST202", "42883"].includes(error.code)) {
      throw new Error("请先执行 0013 数据库更新，再保存转入余额。");
    }
    if (openingBalance && error.message.includes("Request was already used")) {
      throw new Error("本次录入的资料已改变或请求已使用，请先查看顾客列表核对，避免重复添加。");
    }
    if (["42703", "PGRST204"].includes(error.code) && /member_card_opened_date/.test(error.message)) {
      throw new Error("请先执行 0012 数据库更新，再保存办卡日期。");
    }
    if (["42703", "PGRST204"].includes(error.code) && /member_card_type|member_card_amount_cents|haircut_count_(total|remaining)/.test(error.message)) {
      throw new Error("请先执行 0011 会员卡类型数据库更新，再保存会员卡资料。");
    }
    if (["42703", "PGRST204"].includes(error.code) && /follow_up_(date|note)/.test(error.message)) {
      throw new Error("请先执行 0008 数据库更新，再保存回访日期或备注。");
    }
    if (openingBalance) throw new Error(`保存结果未确认，请保持资料不变重试；关闭表单后请先查看顾客列表核对。${error.message}`);
    throw new Error(error.message);
  }
  const customer = data as Customer;
  if (!customer || (openingBalance && (!customer.id || data.user_id !== userData.user.id || customer.balance_cents !== openingBalance.cents))) {
    throw new Error("保存结果未确认，请先查看顾客列表核对，避免重复添加。");
  }
  try {
    await customerCache.customers.put({
      ...customer,
      user_id: userData.user.id,
      cache_key: `${userData.user.id}:${customer.id}`
    });
  } catch {
    throw new Error("服务器已保存顾客资料，但本机缓存更新失败；请查看顾客列表核对，避免重复添加。");
  }
  return customer;
}

export async function updateCustomer(customerId: string, input: NewCustomer, expectedUpdatedAt?: string): Promise<Customer> {
  if (!supabase || !navigator.onLine) throw new Error("需要在线连接 Supabase 后才能修改顾客资料。");
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录后再保存。");
  const changesGuardedFields = "follow_up_date" in input || "follow_up_note" in input || "member_card_opened_date" in input;
  if (changesGuardedFields && !expectedUpdatedAt) throw new Error("请重新读取顾客资料后再修改回访信息或办卡日期。");
  let query = supabase
    .from("customers")
    .update(input)
    .eq("id", customerId)
    .eq("user_id", userData.user.id);
  if (changesGuardedFields && expectedUpdatedAt) query = query.eq("updated_at", expectedUpdatedAt);
  const { data, error } = await query.select("*").single();
  if (error) {
    if (["42703", "PGRST204"].includes(error.code) && /member_card_opened_date/.test(error.message)) {
      throw new Error("请先执行 0012 数据库更新，再保存办卡日期。");
    }
    if (["42703", "PGRST204"].includes(error.code) && /member_card_type|member_card_amount_cents|haircut_count_(total|remaining)/.test(error.message)) {
      throw new Error("请先执行 0011 会员卡类型数据库更新，再保存会员卡资料。");
    }
    if (["42703", "PGRST204"].includes(error.code) && /follow_up_(date|note)/.test(error.message)) {
      throw new Error("请先执行 0008 数据库更新，再保存回访日期或备注。");
    }
    if (changesGuardedFields && error.code === "PGRST116") throw new Error("顾客资料可能已改变或无法访问，请重新读取后核对。");
    throw new Error(error.message);
  }
  const customer = data as Customer;
  try {
    await customerCache.customers.put({
      ...customer,
      user_id: userData.user.id,
      cache_key: `${userData.user.id}:${customer.id}`
    });
  } catch {
    throw new Error("服务器已保存顾客资料，但本机缓存更新失败；请重新读取后核对。");
  }
  return customer;
}

export async function loadServiceRecords(customerId: string): Promise<ServiceRecord[]> {
  if (!supabase || !navigator.onLine) throw new Error("需要联网后才能读取服务记录。");
  const client = supabase;
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录。");
  const userId = userData.user.id;
  const records = await loadAllById<ServiceRecord>((afterId) => {
    let query = client.from("service_records").select("*").eq("user_id", userId).eq("customer_id", customerId).order("id").limit(500);
    if (afterId !== null) query = query.gt("id", afterId);
    return query;
  });
  if (records.some((record) => record.user_id !== userId || record.customer_id !== customerId
    || typeof record.service_date !== "string" || !Number.isFinite(Date.parse(record.service_date))
    || !Array.isArray(record.services) || !record.services.every((name) => typeof name === "string")
    || ![record.haircut_amount_cents, record.perm_amount_cents, record.color_amount_cents, record.care_amount_cents, record.other_amount_cents]
      .every((amount) => Number.isSafeInteger(amount) && amount >= 0))) {
    throw new Error("服务记录包含无法核对的账号、顾客、项目、日期或金额。");
  }
  return records.sort((a, b) => b.service_date.localeCompare(a.service_date));
}

export async function loadCustomerFollowUpHistory(customerId: string): Promise<FollowUpHistory[]> {
  if (!supabase || !navigator.onLine) throw new Error("需要联网后才能查看回访历史。");
  const client = supabase;
  const { data: userData, error: userError } = await client.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录。");
  const userId = userData.user.id;
  type HistoryRow = FollowUpHistory & {
    user_id: string;
    service_records: { customer_id: string; user_id: string };
  };
  const records = await loadAllById<HistoryRow>((afterId) => {
    let query = client.from("service_follow_up_history")
      .select("id, user_id, due_at, started_at, completed_at, summary, service_records!inner(customer_id, user_id)")
      .eq("user_id", userId)
      .eq("service_records.user_id", userId)
      .eq("service_records.customer_id", customerId)
      .order("id").limit(500);
    if (afterId !== null) query = query.gt("id", afterId);
    return query.overrideTypes<HistoryRow[], { merge: false }>();
  });
  for (const record of records) {
    if (record.user_id !== userId || record.service_records?.user_id !== userId
      || record.service_records?.customer_id !== customerId
      || ![record.due_at, record.started_at, record.completed_at].every((date) => typeof date === "string" && Number.isFinite(Date.parse(date)))
      || (record.summary !== null && typeof record.summary !== "string")) {
      throw new Error("回访历史包含无法核对的记录，请稍后重试。");
    }
  }
  return records.sort((a, b) => Date.parse(b.completed_at) - Date.parse(a.completed_at));
}

export async function loadCustomerCharges(customerId: string): Promise<MemberCharge[]> {
  if (!supabase || !navigator.onLine) throw new Error("需要联网后才能查看会员扣款统计。");
  const client = supabase;
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录。");
  return loadAllById<MemberCharge>((afterId) => {
    let query = client
      .from("ledger_transactions")
      .select("id, amount_cents, created_at")
      .eq("customer_id", customerId)
      .eq("kind", "charge")
      .eq("payment_method", "member_balance")
      .order("id")
      .limit(500);
    if (afterId !== null) query = query.gt("id", afterId);
    return query;
  });
}

export async function loadMonthlyRecharges(now: Date): Promise<MemberRecharge[]> {
  if (!supabase || !navigator.onLine) throw new Error("需要联网后才能查看充值统计。");
  if (!Number.isFinite(now.getTime())) throw new Error("统计日期无效。");
  const client = supabase;
  const { data: userData, error: userError } = await client.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录。");
  const userId = userData.user.id;
  const start = new Date(now.getFullYear(), now.getMonth(), 1);
  const end = new Date(now.getFullYear(), now.getMonth() + 1, 1);
  const records = await loadAllById<MemberRecharge>((afterId) => {
    let query = client.from("ledger_transactions")
      .select("id, user_id, kind, amount_cents, payment_method, created_at")
      .eq("user_id", userId).eq("kind", "recharge")
      .gte("created_at", start.toISOString()).lt("created_at", end.toISOString())
      .order("id").limit(500);
    if (afterId !== null) query = query.gt("id", afterId);
    return query;
  });
  if (records.some((record) => record.user_id !== userId || record.kind !== "recharge"
    || !Number.isFinite(Date.parse(record.created_at))
    || Date.parse(record.created_at) < start.getTime() || Date.parse(record.created_at) >= end.getTime())) {
    throw new Error("充值记录包含无法核对的账号或日期。");
  }
  return records;
}

export async function createServiceRecord(customerId: string, input: NewServiceRecord): Promise<ServiceRecord> {
  if (!supabase || !navigator.onLine) throw new Error("需要联网后才能保存服务记录。");
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录。");
  const { data, error } = await supabase
    .from("service_records")
    .insert({ ...input, customer_id: customerId, user_id: userData.user.id })
    .select("*")
    .single();
  if (error) throw new Error(error.message);
  return data as ServiceRecord;
}

export async function loadReminderServiceRecords(): Promise<ReminderServiceRecord[]> {
  return loadReminderRecords(false);
}

class FollowUpStatusUnavailable extends Error {}

async function loadReminderRecords(includeStatus: boolean): Promise<ReminderServiceRecord[]> {
  if (!supabase || !navigator.onLine) throw new Error("需要联网后才能计算回访和邀约名单。");
  const client = supabase;
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录。");
  return loadAllById<ReminderServiceRecord>((afterId) => {
    const table = client.from("service_records");
    let query = (includeStatus
      ? table.select("id, customer_id, service_date, haircut_amount_cents, perm_amount_cents, color_amount_cents, care_amount_cents, other_amount_cents, follow_up_at, follow_up_completed_at")
      : table.select("id, customer_id, service_date, haircut_amount_cents, perm_amount_cents, color_amount_cents, care_amount_cents, other_amount_cents, follow_up_at"))
      .order("id").limit(500);
    if (afterId !== null) query = query.gt("id", afterId);
    return query.then((result) => {
      if (includeStatus && ["42703", "PGRST204"].includes(result.error?.code ?? "") && result.error?.message.includes("follow_up_completed_at")) {
        throw new FollowUpStatusUnavailable();
      }
      return result;
    });
  });
}

export async function loadReminderRecordsWithStatus(): Promise<{ records: ReminderServiceRecord[]; statusAvailable: boolean }> {
  try {
    return { records: await loadReminderRecords(true), statusAvailable: true };
  } catch (reason) {
    if (!(reason instanceof FollowUpStatusUnavailable)) throw reason;
    return { records: await loadReminderRecords(false), statusAvailable: false };
  }
}

export async function completeServiceFollowUp(customerId: string, recordId: string, expectedDueAt: string, startedAt: string, summary: string, requestId: string): Promise<ServiceRecord> {
  if (!supabase || !navigator.onLine) throw new Error("需要联网后才能标记已回访。");
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录。");
  const { data, error } = await supabase.rpc("complete_service_follow_up", {
    p_service_record_id: recordId,
    p_expected_follow_up_at: expectedDueAt,
    p_started_at: startedAt,
    p_summary: summary.trim() || "无",
    p_request_id: requestId
  });
  if (error) {
    if (error.code === "PGRST202") throw new Error("请先执行 0008 数据库更新，再标记已回访。");
    throw new Error(`回访状态未确认：${error.message}。请重新核对后重试。`);
  }
  const result = Array.isArray(data) ? data[0] : data;
  if (!result || result.id !== recordId || result.customer_id !== customerId || result.user_id !== userData.user.id
    || !result.follow_up_at || Date.parse(result.follow_up_at) !== Date.parse(expectedDueAt)
    || !result.follow_up_completed_at || !Number.isFinite(Date.parse(result.follow_up_completed_at))
    || !result.follow_up_started_at || Date.parse(result.follow_up_started_at) !== Date.parse(startedAt)
    || result.follow_up_summary !== (summary.trim() || "无") || result.follow_up_request_id !== requestId) {
    throw new Error("服务器未返回有效回访状态，请重新核对后重试。");
  }
  return result as ServiceRecord;
}

export async function loadAppointmentsForDay(day: string): Promise<Appointment[]> {
  if (!supabase || !navigator.onLine) throw new Error("需要联网后才能查看预约。");
  const client = supabase;
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录。");
  const start = new Date(`${day}T00:00:00`);
  const end = new Date(start);
  end.setDate(end.getDate() + 1);
  const records = await loadAllById<Appointment>((afterId) => {
    let query = client.from("appointments").select("*")
      .gte("starts_at", start.toISOString())
      .lt("starts_at", end.toISOString())
      .order("id").limit(500);
    if (afterId !== null) query = query.gt("id", afterId);
    return query;
  });
  return records.sort((a, b) => Date.parse(a.starts_at) - Date.parse(b.starts_at) || a.id.localeCompare(b.id));
}

export async function loadCustomerAppointments(customerId: string): Promise<Appointment[]> {
  if (!supabase || !navigator.onLine) throw new Error("需要联网后才能查看预约历史。");
  const client = supabase;
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录。");
  const userId = userData.user.id;
  const records = await loadAllById<Appointment>((afterId) => {
    let query = client.from("appointments").select("*")
      .eq("user_id", userId).eq("customer_id", customerId)
      .order("id").limit(500);
    if (afterId !== null) query = query.gt("id", afterId);
    return query;
  });
  if (records.some((record) => record.user_id !== userId || record.customer_id !== customerId
    || typeof record.starts_at !== "string" || !Number.isFinite(Date.parse(record.starts_at))
    || (record.actual_arrived_at != null && (typeof record.actual_arrived_at !== "string" || !Number.isFinite(Date.parse(record.actual_arrived_at))))
    || !appointmentStatuses.includes(record.status)
    || !Array.isArray(record.services) || !record.services.every((service) => typeof service === "string"))) {
    throw new Error("预约历史包含无法核对的账号、顾客、状态、日期或项目。");
  }
  return records.sort((a, b) => Date.parse(b.starts_at) - Date.parse(a.starts_at) || a.id.localeCompare(b.id));
}

export async function createAppointment(input: NewAppointment): Promise<Appointment> {
  if (!supabase || !navigator.onLine) throw new Error("需要联网后才能保存预约。");
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录。");
  const { data, error } = await supabase
    .from("appointments")
    .insert({ ...input, user_id: userData.user.id })
    .select("*")
    .single();
  if (error) throw new Error(error.message);
  return data as Appointment;
}

export async function createGuestAppointment(input: NewGuestAppointment, requestId: string): Promise<{ customer: Customer; appointment: Appointment; cacheWarning: string | null }> {
  if (!supabase || !navigator.onLine) throw new Error("需要联网后才能保存预约。");
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录。");
  const { data, error } = await supabase.rpc("create_non_member_appointment", {
    p_request_id: requestId,
    p_name: input.customer_name,
    p_starts_at: input.starts_at,
    p_ends_at: input.ends_at,
    p_services: input.services,
    p_special_request: input.special_request,
    p_note: input.note
  });
  if (error) {
    if (error.code === "PGRST202" || /could not find the function/i.test(error.message)) {
      throw new Error("请先在 Supabase 执行 0005_non_member_appointments.sql 数据库更新，再创建非会员预约。");
    }
    throw new Error(`预约结果未确认：${error.message}。请保持内容不变重试，或先核对日程和非会员档案。`);
  }
  const result = Array.isArray(data) ? data[0] : data;
  if (!result?.customer?.id || result.customer.customer_type !== "non_member"
    || !result?.appointment?.id || result.appointment.customer_id !== result.customer.id) {
    throw new Error("服务器未返回有效预约结果，请保持内容不变重试，或先核对日程和非会员档案。");
  }
  const customer = result.customer as Customer;
  let cacheWarning: string | null = null;
  try {
    await customerCache.customers.put({
      ...customer,
      user_id: userData.user.id,
      cache_key: `${userData.user.id}:${customer.id}`
    });
  } catch {
    cacheWarning = "预约和档案已保存，但本机缓存更新失败；离线时可能看不到新档案。";
  }
  return { customer, appointment: result.appointment as Appointment, cacheWarning };
}

export async function updateAppointmentStatus(appointmentId: string, status: AppointmentStatus, previousStatus: AppointmentStatus): Promise<Appointment> {
  if (!supabase || !navigator.onLine) throw new Error("需要联网后才能更新预约状态。");
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录。");
  const now = new Date().toISOString();
  const changes: Partial<Appointment> = { status, status_changed_at: now };
  if (status === "arrived") changes.actual_arrived_at = now;
  if (status === "cancelled") changes.cancelled_at = now;
  if (status === "no_show") changes.no_show_at = now;
  const { data, error } = await supabase
    .from("appointments")
    .update(changes)
    .eq("id", appointmentId)
    .eq("status", previousStatus)
    .select("*")
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error("预约状态已变化，请重新打开日程后再操作。");
  return data as Appointment;
}

export async function getPendingLedgerTransaction(customerId: string): Promise<PendingTransaction | undefined> {
  if (!supabase) return undefined;
  const { data, error } = await supabase.auth.getSession();
  if (error || !data.session?.user) throw new Error("登录状态已失效，请重新登录。");
  return customerCache.pendingTransactions
    .where("[user_id+customer_id]")
    .equals([data.session.user.id, customerId])
    .first();
}

export async function applyLedgerTransaction(
  customerId: string,
  kind: LedgerKind,
  amountCents: number,
  paymentMethod: PaymentMethod,
  note: string,
  idempotencyKey: string,
  confirmDuplicate = false,
  updateDiscount = false,
  discountPercent: number | null = null,
  originalAmountCents: number | null = null,
  appliedDiscountPercent: number | null = null
): Promise<{ balanceCents: number; discountPercent: number | null; applied: boolean }> {
  if (!supabase || !navigator.onLine) throw new Error("离线时不能充值或扣款，请联网后重试。");
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0) throw new Error("金额必须大于 0。");
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录。");
  const pending = await getPendingLedgerTransaction(customerId);
  if (pending && pending.idempotency_key !== idempotencyKey) {
    throw new Error("这位顾客有一笔结果待核对的交易，请先重试原操作。");
  }
  const request: PendingTransaction = {
    idempotency_key: idempotencyKey,
    user_id: userData.user.id,
    customer_id: customerId,
    kind,
    amount_cents: amountCents,
    payment_method: paymentMethod,
    note,
    original_amount_cents: originalAmountCents,
    applied_discount_percent: appliedDiscountPercent,
    update_discount: updateDiscount,
    discount_percent: updateDiscount ? discountPercent : null,
    created_at: new Date().toISOString()
  };
  const saved = await customerCache.pendingTransactions.get(idempotencyKey);
  if (saved && (
    saved.user_id !== request.user_id
    || saved.customer_id !== customerId
    || saved.kind !== kind
    || saved.amount_cents !== amountCents
    || saved.payment_method !== paymentMethod
    || saved.note !== note
    || (saved.original_amount_cents ?? null) !== originalAmountCents
    || (saved.applied_discount_percent ?? null) !== appliedDiscountPercent
    || Boolean(saved.update_discount) !== updateDiscount
    || (saved.update_discount && saved.discount_percent !== discountPercent)
  )) {
    throw new Error("待核对交易内容与原请求不一致，已阻止重复记账。");
  }
  if (!saved) await customerCache.pendingTransactions.add(request);

  const { data, error } = await supabase.rpc("apply_member_transaction_with_discount", {
    p_customer_id: customerId,
    p_kind: kind,
    p_amount_cents: amountCents,
    p_payment_method: paymentMethod,
    p_idempotency_key: idempotencyKey,
    p_note: note || null,
    p_confirm_duplicate: confirmDuplicate,
    p_update_discount: updateDiscount,
    p_discount_percent: updateDiscount ? discountPercent : null
  });
  if (error) {
    if (/Authentication required|Customer not found|Unsupported transaction kind|Unsupported payment method|Amount must|Insufficient member balance|Discount must|Idempotency key/i.test(error.message)) {
      await customerCache.pendingTransactions.delete(idempotencyKey);
    }
    throw new Error(error.message);
  }
  const result = Array.isArray(data) ? data[0] : data;
  if (!result || result.balance_cents === null || result.balance_cents === undefined
    || !Object.hasOwn(result, "discount_percent") || typeof result.applied !== "boolean") {
    throw new Error("服务器未返回有效交易结果，请核对流水。");
  }
  const balance = Number(result?.balance_cents);
  if (!Number.isSafeInteger(balance) || balance < 0) throw new Error("服务器未返回有效余额，请核对流水。");
  const updatedDiscount = result?.discount_percent === null || result?.discount_percent === undefined
    ? null
    : Number(result.discount_percent);
  if (updatedDiscount !== null && (!Number.isInteger(updatedDiscount) || updatedDiscount < 0 || updatedDiscount > 100)) {
    throw new Error("服务器未返回有效会员折扣，请核对会员资料。");
  }
  const applied = Boolean(result?.applied);
  const cached = await customerCache.customers.get(`${userData.user.id}:${customerId}`);
  if (cached) await customerCache.customers.put({
    ...cached,
    balance_cents: balance,
    discount_percent: updatedDiscount
  });
  await customerCache.pendingTransactions.delete(idempotencyKey);
  return { balanceCents: balance, discountPercent: updatedDiscount, applied };
}
