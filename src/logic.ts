import type { VoicePreview } from "./types";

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
  const numeric = text.match(/(\d{1,2})(?:\.\d+)?\s*折/);
  if (numeric) {
    const value = Number(numeric[1]);
    return value >= 1 && value <= 10 ? value * 10 : null;
  }
  const chinese = text.match(/([一二两三四五六七八九])折/);
  return chinese ? chineseDigits[chinese[1]] * 10 : null;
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
