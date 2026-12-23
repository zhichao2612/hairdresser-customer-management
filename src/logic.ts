import type { Customer, MemberCardType, MemberCharge, MemberRecharge, ReminderServiceRecord, ServiceRecord, TextAssistantCommand, TextChargePreview } from "./types";

export function effectiveMemberDiscount(cardType: MemberCardType | null | undefined, discountPercent: number | null): number {
  return cardType === "original_price" ? 100 : discountPercent ?? 100;
}

export function shiftAppointmentDay(day: string, amount: -1 | 1): string {
  const date = new Date(`${day}T12:00:00`);
  const formatDay = () => `${String(date.getFullYear()).padStart(4, "0")}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  if (!Number.isFinite(date.getTime()) || formatDay() !== day) throw new Error("预约日期无效。");
  date.setDate(date.getDate() + amount);
  return formatDay();
}

export const reminderCategories = [
  { key: "haircut", label: "剪发", field: "haircut_amount_cents" },
  { key: "perm", label: "烫发", field: "perm_amount_cents" },
  { key: "color", label: "染发", field: "color_amount_cents" },
  { key: "care", label: "护理", field: "care_amount_cents" }
] as const;
export type ReminderCategory = typeof reminderCategories[number]["key"];
export type ReminderRules = Record<ReminderCategory, string>;

export function calculateDueReminders(
  customers: Customer[],
  records: ReminderServiceRecord[],
  rules: ReminderRules,
  commandDays: number | null,
  now = new Date()
) {
  const currentTime = now.getTime();
  if (!Number.isFinite(currentTime)) throw new Error("提醒计算日期无效。");
  const latest = new Map<string, Partial<Record<ReminderCategory, number>>>();
  const followUps = new Map<string, { dates: Set<string>; records: ReminderServiceRecord[] }>();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

  if (commandDays === null) {
    for (const record of records) {
      const serviceTime = Date.parse(record.service_date);
      const followUpTime = record.follow_up_at === null ? null : Date.parse(record.follow_up_at);
      if (!Number.isFinite(serviceTime) || (followUpTime !== null && !Number.isFinite(followUpTime))) {
        throw new Error("服务记录包含无效日期，无法计算提醒。");
      }
      if (reminderCategories.some(({ field }) => !Number.isSafeInteger(record[field]) || record[field] < 0)) {
        throw new Error("服务记录包含无效金额，无法计算提醒。");
      }
      if (serviceTime > currentTime) continue;

      const customerDates = latest.get(record.customer_id) ?? {};
      for (const { key, field } of reminderCategories) {
        if (record[field] > 0 && (customerDates[key] === undefined || serviceTime > customerDates[key])) {
          customerDates[key] = serviceTime;
        }
      }
      latest.set(record.customer_id, customerDates);

      if (followUpTime !== null && record.follow_up_completed_at == null) {
        const date = new Date(followUpTime);
        const dueDate = new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
        if (dueDate <= today) {
          const plans = followUps.get(record.customer_id) ?? { dates: new Set<string>(), records: [] };
          plans.dates.add(date.toLocaleDateString("zh-CN"));
          plans.records.push(record);
          followUps.set(record.customer_id, plans);
        }
      }
    }
  }

  const due: { customer: Customer; reasons: string[]; followUpRecords: ReminderServiceRecord[] }[] = [];
  for (const customer of customers) {
    const reasons: string[] = [];
    if (commandDays !== null) {
      if (customer.last_visit_at) {
        const visit = Date.parse(customer.last_visit_at);
        if (!Number.isFinite(visit)) throw new Error("顾客最近到店日期无效，无法计算提醒。");
        const age = Math.max(0, Math.floor((currentTime - visit) / 86400000));
        if (age > commandDays) reasons.push(`超过 ${commandDays} 天未到店`);
      }
    } else {
      const dates = latest.get(customer.id);
      for (const { key, label } of reminderCategories) {
        const threshold = Number(rules[key]);
        const visit = dates?.[key];
        if (Number.isInteger(threshold) && threshold > 0 && visit !== undefined
          && Math.floor((currentTime - visit) / 86400000) > threshold) {
          reasons.push(`${label}已超过 ${threshold} 天`);
        }
      }
      for (const date of followUps.get(customer.id)?.dates ?? []) reasons.push(`计划回访（${date}）`);
    }
    if (reasons.length) due.push({ customer, reasons, followUpRecords: commandDays === null ? followUps.get(customer.id)?.records ?? [] : [] });
  }
  return due;
}

const chineseDigits: Record<string, number> = {
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9
};

export function formatMoney(cents: number): string {
  return new Intl.NumberFormat("zh-CN", {
    style: "currency",
    currency: "CNY",
    minimumFractionDigits: 2
  }).format(cents / 100);
}

export function isLowMemberBalance(balanceCents: number, cardAmountCents: number | null | undefined): boolean {
  if (!Number.isSafeInteger(balanceCents) || balanceCents < 0
    || (cardAmountCents !== null && cardAmountCents !== undefined
      && (!Number.isSafeInteger(cardAmountCents) || cardAmountCents <= 0))) {
    throw new RangeError("余额提醒参数无效。");
  }
  if (cardAmountCents === null || cardAmountCents === undefined) return false;
  return BigInt(balanceCents) * 100n <= BigInt(cardAmountCents) * 25n;
}

function monthsBefore(now: Date, months: number): Date {
  const result = new Date(now);
  const day = result.getDate();
  result.setDate(1);
  result.setMonth(result.getMonth() - months);
  const lastDay = new Date(result.getFullYear(), result.getMonth() + 1, 0).getDate();
  result.setDate(Math.min(day, lastDay));
  return result;
}

export function summarizeMemberCharges(charges: MemberCharge[], now = new Date()) {
  const currentTime = now.getTime();
  if (!Number.isFinite(currentTime)) throw new Error("统计日期无效。");
  const monthStart = new Date(now.getFullYear(), now.getMonth(), 1).getTime();
  const sixMonthsStart = monthsBefore(now, 6).getTime();
  const yearStart = monthsBefore(now, 12).getTime();
  let latest: MemberCharge | null = null;
  let monthCents = 0;
  let sixMonthsCents = 0;
  let yearCents = 0;
  for (const charge of charges) {
    const time = Date.parse(charge.created_at);
    if (!Number.isFinite(time) || !Number.isSafeInteger(charge.amount_cents) || charge.amount_cents <= 0) {
      throw new Error("扣款记录包含无效金额或日期，无法统计。");
    }
    if (time > currentTime) continue;
    if (!latest || time > Date.parse(latest.created_at)) latest = charge;
    if (time >= monthStart) monthCents += charge.amount_cents;
    if (time >= sixMonthsStart) sixMonthsCents += charge.amount_cents;
    if (time >= yearStart) yearCents += charge.amount_cents;
    if (![monthCents, sixMonthsCents, yearCents].every(Number.isSafeInteger)) {
      throw new Error("扣款统计金额超出安全范围。");
    }
  }
  return { latest, monthCents, sixMonthsCents, yearCents };
}

export function summarizeMonthlyRecharges(records: MemberRecharge[], now: Date) {
  if (!Number.isFinite(now.getTime())) throw new Error("统计日期无效。");
  const totals = { cash: 0, wechat: 0, other: 0, total: 0 };
  for (const record of records) {
    const time = Date.parse(record.created_at);
    if (!Number.isFinite(time) || !Number.isSafeInteger(record.amount_cents) || record.amount_cents <= 0
      || !["cash", "wechat", "other", "manual"].includes(record.payment_method)) {
      throw new Error("充值记录包含无效金额、日期或收款方式，无法统计。");
    }
    if (time > now.getTime()) continue;
    const category = record.payment_method === "manual" ? "other" : record.payment_method;
    totals[category] += record.amount_cents;
    totals.total += record.amount_cents;
    if (!Number.isSafeInteger(totals[category]) || !Number.isSafeInteger(totals.total)) throw new Error("充值统计金额超出安全范围。");
  }
  return totals;
}

export function summarizeServiceVisits(records: Pick<ServiceRecord, "service_date">[], now = new Date()) {
  const currentTime = now.getTime();
  if (!Number.isFinite(currentTime)) throw new Error("统计日期无效。");
  const days = new Set<number>();
  for (const record of records) {
    const date = new Date(record.service_date);
    if (!Number.isFinite(date.getTime())) throw new Error("服务记录包含无效日期，无法统计到店频率。");
    if (date.getTime() > currentTime) continue;
    days.add(Math.floor(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / 86400000));
  }
  const dates = [...days].sort((a, b) => a - b);
  return {
    visitDays: dates.length,
    averageIntervalDays: dates.length > 1 ? Math.round((dates[dates.length - 1] - dates[0]) / (dates.length - 1)) : null
  };
}

type CategoryServiceRecord = Pick<ServiceRecord, "service_date" | "haircut_amount_cents" | "perm_amount_cents" | "color_amount_cents" | "care_amount_cents" | "other_amount_cents">;

export function summarizeServiceCategories(records: CategoryServiceRecord[], now = new Date()) {
  const currentTime = now.getTime();
  if (!Number.isFinite(currentTime)) throw new Error("统计日期无效。");
  const totals = { haircut: 0, perm: 0, color: 0, care: 0, other: 0 };
  for (const record of records) {
    const time = Date.parse(record.service_date);
    if (!Number.isFinite(time)) throw new Error("服务记录包含无效日期，无法统计项目金额。");
    const amounts = [record.haircut_amount_cents, record.perm_amount_cents, record.color_amount_cents, record.care_amount_cents, record.other_amount_cents];
    if (!amounts.every((amount) => Number.isSafeInteger(amount) && amount >= 0)) throw new Error("服务记录包含无效金额，无法统计项目金额。");
    if (time > currentTime) continue;
    totals.haircut += amounts[0];
    totals.perm += amounts[1];
    totals.color += amounts[2];
    totals.care += amounts[3];
    totals.other += amounts[4];
  }
  const total = Object.values(totals).reduce((sum, amount) => sum + amount, 0);
  if (!Number.isSafeInteger(total)) throw new Error("服务项目金额超出安全范围。");
  return { ...totals, total };
}

export function summarizeCustomerServiceCategories(records: (CategoryServiceRecord & Pick<ServiceRecord, "services">)[], now = new Date()) {
  const totals = summarizeServiceCategories(records, now);
  const days = {
    haircut: new Set<number>(),
    perm: new Set<number>(),
    color: new Set<number>(),
    care: new Set<number>(),
    other: new Set<number>()
  };
  for (const record of records) {
    const date = new Date(record.service_date);
    if (!Array.isArray(record.services) || !record.services.every((service) => typeof service === "string")) {
      throw new Error("服务记录包含无效项目名称，无法统计项目天数。");
    }
    if (date.getTime() > now.getTime()) continue;
    const day = Date.UTC(date.getFullYear(), date.getMonth(), date.getDate());
    const names = new Set(record.services.flatMap((service) => service.split(/[\s,，、;；]+/)).filter(Boolean));
    if (record.haircut_amount_cents > 0 || names.has("剪发")) days.haircut.add(day);
    if (record.perm_amount_cents > 0 || names.has("烫发")) days.perm.add(day);
    if (record.color_amount_cents > 0 || names.has("染发")) days.color.add(day);
    if (record.care_amount_cents > 0 || names.has("护理")) days.care.add(day);
    if (record.other_amount_cents > 0 || names.has("其他")) days.other.add(day);
  }
  return {
    ...totals,
    days: {
      haircut: days.haircut.size,
      perm: days.perm.size,
      color: days.color.size,
      care: days.care.size,
      other: days.other.size
    }
  };
}

export function parseAmountToCents(value: string): number | null {
  const normalized = value.trim();
  if (!/^(?:\d+)(?:\.\d{1,2})?$/.test(normalized)) return null;
  const [whole, fraction = ""] = normalized.split(".");
  const cents = BigInt(whole) * 100n + BigInt(fraction.padEnd(2, "0"));
  return cents <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(cents) : null;
}

export function isWithinAppointmentWindow(startMinutes: number, durationMinutes: number): boolean {
  return Number.isInteger(startMinutes)
    && Number.isInteger(durationMinutes)
    && durationMinutes > 0
    && startMinutes >= 10 * 60
    && startMinutes < 21 * 60
    && startMinutes + durationMinutes <= 21 * 60;
}

export function appointmentArrivalTiming(startsAt: string, arrivedAt: string): "early" | "on_time" | "late" {
  const differenceMinutes = (Date.parse(arrivedAt) - Date.parse(startsAt)) / 60000;
  if (differenceMinutes < -5) return "early";
  if (differenceMinutes > 5) return "late";
  return "on_time";
}

export function calculateDiscountedCents(originalCents: number, discountPercent: number): number {
  if (!Number.isSafeInteger(originalCents) || originalCents < 0) {
    throw new RangeError("金额必须是非负整数分");
  }
  if (!Number.isInteger(discountPercent) || discountPercent < 0 || discountPercent > 100) {
    throw new RangeError("折扣必须是 0 到 100 的整数百分比");
  }
  return Math.round((originalCents * discountPercent) / 100);
}

function parseDiscount(text: string): number | null {
  const matches = [...text.matchAll(/(\d+(?:\.\d+)?|[一二两三四五六七八九十]+)\s*折/g)];
  if (matches.length !== 1 || /点[零〇一二两三四五六七八九十]+\s*折/.test(text)) return null;
  const value = matches[0][1] === "十" ? 10 : chineseDigits[matches[0][1]] ?? Number(matches[0][1]);
  const percent = value * 10;
  return value >= 0 && value <= 10 && Number.isInteger(percent) ? percent : null;
}

function parseChineseInteger(value: string): number | null {
  const digits: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  if (/^\d+$/.test(value)) return Number(value);
  if (value === "十") return 10;
  if (value.startsWith("十")) return 10 + (digits[value.slice(1)] ?? 0);
  if (value.endsWith("十")) return (digits[value[0]] ?? 0) * 10;
  const tenIndex = value.indexOf("十");
  if (tenIndex > 0) return (digits[value.slice(0, tenIndex)] ?? 0) * 10 + (digits[value.slice(tenIndex + 1)] ?? 0);
  return digits[value] ?? null;
}

function parseMemberDiscount(text: string): number | null {
  return parseDiscount(text);
}

export function parseTextAssistantCommand(text: string): TextAssistantCommand | null {
  if (/(?:新增|添加|新建).{0,8}(?:会员|顾客|客人)/.test(text)) {
    const customerWord = text.match(/(?:会员|顾客|客人)/);
    if (!customerWord || customerWord.index === undefined) return null;
    const details = text.slice(customerWord.index + customerWord[0].length)
      .split(/(?:充值|充值金额|折扣|微信名|手机号|电话|备注|\d+(?:\.\d+)?\s*(?:元|块)|\d+\s*折)/)[0];
    const nameParts = details.split(/[，,。；;、\s]+/).map((part) => part.trim()).filter(Boolean);
    let fullName = (nameParts[0] ?? "").replace(/^(?:叫|名字是|姓名是)/, "").replace(/[^\u4e00-\u9fa5]/g, "");
    if (/大小的小/.test(nameParts.join("")) && fullName.length > 0) fullName = `小${fullName.slice(1)}`;
    if (/弓长(?:张的)?张/.test(nameParts.join("")) && fullName.length > 0) fullName = `${fullName.slice(0, -1)}张`;
    if (fullName.length < 2 || fullName.length > 8) return null;

    const discountPercent = parseMemberDiscount(text);
    if (/折/.test(text) && discountPercent === null) return null;
    const recharge = text.match(/充值\s*(\d+(?:\.\d{1,2})?)\s*(?:元|块)/);
    const rechargeAmountCents = recharge ? parseAmountToCents(recharge[1]) : null;
    if (recharge && (rechargeAmountCents === null || rechargeAmountCents <= 0)) return null;
    return {
      type: "create_customer",
      fullName,
      discountPercent,
      rechargeAmountCents,
      sourceText: text
    };
  }

  if (/(?:没来|未到店|没到店|待邀约|超过.{1,8}(?:天|个月?))/.test(text)) {
    const dayMatch = text.match(/超过\s*(\d+|[一二两三四五六七八九十]+)\s*天/);
    const monthMatch = text.match(/超过\s*(\d+|[一二两三四五六七八九十]+)\s*个?月/);
    const count = dayMatch ? parseChineseInteger(dayMatch[1]) : monthMatch ? parseChineseInteger(monthMatch[1]) : null;
    const days = count === null ? null : dayMatch ? count : count * 30;
    return { type: "overdue_customers", days, sourceText: text };
  }

  return null;
}

export function parseTextChargeCommand(text: string): TextChargePreview | null {
  if (/另外|组合支付|不打折|特价|退款|充值/.test(text)) return null;

  const customer = text.match(/(?:今天|刚刚|刚才)?\s*([\u4e00-\u9fa5]{2,6}?)\s*(?:今天)?\s*(?:过来|来店|来|做了|烫了|染了|剪了|烫发|染发|剪发|护理|拉直)/);
  const service = text.match(/(烫发|烫了头发|染发|染了头发|剪发|剪了头发|护理|拉直)/);
  const amount = text.match(/(\d+(?:\.\d{1,2})?)\s*元/);
  const discountPercent = parseDiscount(text);
  if (!customer || !service || !amount || discountPercent === null) return null;

  const serviceName = service[1].includes("烫") ? "烫发"
    : service[1].includes("染") ? "染发"
      : service[1].includes("剪") ? "剪发"
        : service[1];
  const originalCents = Math.round(Number(amount[1]) * 100);
  if (!Number.isSafeInteger(originalCents)) return null;

  return {
    kind: "charge",
    customerName: customer[1],
    serviceName,
    originalCents,
    discountPercent,
    amountCents: calculateDiscountedCents(originalCents, discountPercent),
    sourceText: text
  };
}
