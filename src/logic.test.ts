import { describe, expect, it } from "vitest";
import { calculateDiscountedCents, formatMoney, parseAmountToCents, parseChargeCommand } from "./logic";

describe("customer business calculations", () => {
  it("calculates a discount without floating-point currency", () => {
    expect(calculateDiscountedCents(128000, 60)).toBe(76800);
    expect(formatMoney(76800)).toBe("¥768.00");
    expect(() => calculateDiscountedCents(-1, 60)).toThrow(RangeError);
    expect(() => calculateDiscountedCents(1000, 101)).toThrow(RangeError);
  });

  it("parses service amounts as integer cents and rejects invalid precision", () => {
    expect(parseAmountToCents("1280")).toBe(128000);
    expect(parseAmountToCents("12.3")).toBe(1230);
    expect(parseAmountToCents("12.34")).toBe(1234);
    expect(parseAmountToCents("12.345")).toBeNull();
    expect(parseAmountToCents("-1")).toBeNull();
    expect(parseAmountToCents("")).toBeNull();
  });

  it("parses a supported voice charge into a confirmation preview", () => {
    expect(parseChargeCommand("今天林小满过来烫发1280元，六折，会员卡扣款")).toMatchObject({
      customerName: "林小满",
      serviceName: "烫发",
      originalCents: 128000,
      discountPercent: 60,
      amountCents: 76800
    });
  });

  it("refuses ambiguous multi-item, special-price, and incomplete commands", () => {
    expect(parseChargeCommand("今天林小满烫发1280元，另外护理198元，六折")).toBeNull();
    expect(parseChargeCommand("林小满烫发1280元，六折，护理不打折")).toBeNull();
    expect(parseChargeCommand("林小满烫发1280元")).toBeNull();
  });
});
