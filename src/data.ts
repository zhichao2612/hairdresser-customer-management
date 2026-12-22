import { customerCache, type CachedCustomer, type PendingTransaction } from "./db";
import { supabase } from "./supabase";
import type { Customer, LedgerKind, NewCustomer, NewServiceRecord, PaymentMethod, ServiceRecord } from "./types";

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
  const { data: sessionData, error: sessionError } = await supabase.auth.getSession();
  const userId = sessionData.session?.user.id;
  if (sessionError || !userId) throw new Error("登录状态已失效，请重新登录。");
  if (navigator.onLine) {
    const { data, error } = await supabase.from("customers").select("*").order("created_at", { ascending: false });
    if (!error && data) {
      await customerCache.customers.bulkPut(data.map((customer) => ({
        ...customer,
        cache_key: `${userId}:${customer.id}`
      })) as CachedCustomer[]);
      return { customers: data as Customer[], offline: false };
    }
  }
  const cached = await customerCache.customers.where("user_id").equals(userId).toArray();
  if (cached.length > 0) return { customers: cached, offline: true };
  throw new Error("暂时无法连接服务器，且本机还没有缓存顾客资料。");
}

export async function createCustomer(input: NewCustomer): Promise<Customer> {
  if (!supabase || !navigator.onLine) throw new Error("需要在线连接 Supabase 后才能保存顾客资料。");
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录后再保存。");
  const { data, error } = await supabase.from("customers").insert({ ...input, user_id: userData.user.id }).select("*").single();
  if (error) throw new Error(error.message);
  const customer = data as Customer;
  await customerCache.customers.put({
    ...customer,
    user_id: userData.user.id,
    cache_key: `${userData.user.id}:${customer.id}`
  });
  return customer;
}

export async function updateCustomer(customerId: string, input: NewCustomer): Promise<Customer> {
  if (!supabase || !navigator.onLine) throw new Error("需要在线连接 Supabase 后才能修改顾客资料。");
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录后再保存。");
  const { data, error } = await supabase
    .from("customers")
    .update(input)
    .eq("id", customerId)
    .select("*")
    .single();
  if (error) throw new Error(error.message);
  const customer = data as Customer;
  await customerCache.customers.put({
    ...customer,
    user_id: userData.user.id,
    cache_key: `${userData.user.id}:${customer.id}`
  });
  return customer;
}

export async function loadServiceRecords(customerId: string): Promise<ServiceRecord[]> {
  if (!supabase || !navigator.onLine) throw new Error("需要联网后才能读取服务记录。");
  const { data: userData, error: userError } = await supabase.auth.getUser();
  if (userError || !userData.user) throw new Error("登录状态已失效，请重新登录。");
  const { data, error } = await supabase
    .from("service_records")
    .select("*")
    .eq("customer_id", customerId)
    .order("service_date", { ascending: false });
  if (error) throw new Error(error.message);
  return data as ServiceRecord[];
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
  confirmDuplicate = false
): Promise<number> {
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
  )) {
    throw new Error("待核对交易内容与原请求不一致，已阻止重复记账。");
  }
  if (!saved) await customerCache.pendingTransactions.add(request);

  const { data, error } = await supabase.rpc("apply_member_transaction", {
    p_customer_id: customerId,
    p_kind: kind,
    p_amount_cents: amountCents,
    p_payment_method: paymentMethod,
    p_idempotency_key: idempotencyKey,
    p_note: note || null,
    p_confirm_duplicate: confirmDuplicate
  });
  if (error) {
    if (/Authentication required|Customer not found|Unsupported transaction kind|Unsupported payment method|Amount must|Insufficient member balance|Idempotency key/i.test(error.message)) {
      await customerCache.pendingTransactions.delete(idempotencyKey);
    }
    throw new Error(error.message);
  }
  const result = Array.isArray(data) ? data[0] : data;
  const balance = Number(result?.balance_cents);
  if (!Number.isSafeInteger(balance) || balance < 0) throw new Error("服务器未返回有效余额，请核对流水。");
  const cached = await customerCache.customers.get(`${userData.user.id}:${customerId}`);
  if (cached) await customerCache.customers.put({ ...cached, balance_cents: balance });
  await customerCache.pendingTransactions.delete(idempotencyKey);
  return balance;
}
