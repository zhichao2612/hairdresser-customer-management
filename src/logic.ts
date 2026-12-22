import type { VoiceCommand, VoicePreview } from "./types";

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

export function parseAmountToCents(value: string): number | null {
  const normalized = value.trim();
  if (!/^(?:\d+)(?:\.\d{1,2})?$/.test(normalized)) return null;
  const cents = Math.round(Number(normalized) * 100);
  return Number.isSafeInteger(cents) ? cents : null;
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

export function parseVoiceCommand(text: string): VoiceCommand | null {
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

export function parseChargeCommand(text: string): VoicePreview | null {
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
