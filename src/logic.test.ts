import { describe, expect, it } from "vitest";
import { appointmentArrivalTiming, calculateDiscountedCents, formatMoney, isWithinAppointmentWindow, parseAmountToCents, parseChargeCommand, parseVoiceCommand } from "./logic";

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

  it("allows appointments only within the configured daily window", () => {
    expect(isWithinAppointmentWindow(600, 60)).toBe(true);
    expect(isWithinAppointmentWindow(1230, 30)).toBe(true);
    expect(isWithinAppointmentWindow(599, 30)).toBe(false);
    expect(isWithinAppointmentWindow(1245, 30)).toBe(false);
    expect(isWithinAppointmentWindow(1260, 30)).toBe(false);
  });

  it("classifies arrival more than five minutes early or late", () => {
    expect(appointmentArrivalTiming("2026-01-01T10:00:00Z", "2026-01-01T09:54:00Z")).toBe("early");
    expect(appointmentArrivalTiming("2026-01-01T10:00:00Z", "2026-01-01T10:05:00Z")).toBe("on_time");
    expect(appointmentArrivalTiming("2026-01-01T10:00:00Z", "2026-01-01T10:06:00Z")).toBe("late");
  });

  it("parses a spoken new-member command without saving or charging", () => {
    expect(parseVoiceCommand("帮我新增一个会员，小张，大小的小，弓长张的张，充值5000元，6折")).toMatchObject({
      type: "create_customer",
      fullName: "小张",
      discountPercent: 60,
      rechargeAmountCents: 500000
    });
    expect(parseVoiceCommand("帮我新增会员，小王，6折")).toMatchObject({
      type: "create_customer",
      fullName: "小王",
      discountPercent: 60,
      rechargeAmountCents: null
    });
  });

  it("preserves decimal discounts and rejects ambiguous discount phrases", () => {
    expect(parseVoiceCommand("新增会员小张，6.5折")).toMatchObject({ discountPercent: 65 });
    expect(parseChargeCommand("林小满今天烫发1280元，6.5折")?.discountPercent).toBe(65);
    expect(parseVoiceCommand("新增会员小张，6.55折")).toBeNull();
    expect(parseChargeCommand("林小满今天烫发1280元，六点五折")).toBeNull();
    expect(parseChargeCommand("林小满今天烫发1280元，六折或七折")).toBeNull();
  });

  it("parses overdue-customer requests into day thresholds", () => {
    expect(parseVoiceCommand("帮我看一下超过两个月没来的客人有哪些")).toMatchObject({
      type: "overdue_customers",
      days: 60
    });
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
