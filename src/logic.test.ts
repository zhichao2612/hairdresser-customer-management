import { describe, expect, it } from "vitest";
import { appointmentArrivalTiming, calculateDiscountedCents, calculateDueReminders, effectiveMemberDiscount, formatMoney, isLowMemberBalance, isWithinAppointmentWindow, parseAmountToCents, parseTextAssistantCommand, parseTextChargeCommand, shiftAppointmentDay, summarizeCustomerServiceCategories, summarizeMemberCharges, summarizeMonthlyRecharges, summarizeServiceCategories, summarizeServiceVisits } from "./logic";
import type { Customer, MemberRecharge, ReminderServiceRecord } from "./types";

describe("customer business calculations", () => {
  it("flags balances at or below 25 percent of the configured card amount", () => {
    expect(isLowMemberBalance(37500, 150000)).toBe(true);
    expect(isLowMemberBalance(37501, 150000)).toBe(false);
    expect(isLowMemberBalance(75000, 300000)).toBe(true);
    expect(isLowMemberBalance(75001, 300000)).toBe(false);
    expect(isLowMemberBalance(125000, 500000)).toBe(true);
    expect(isLowMemberBalance(125001, 500000)).toBe(false);
    expect(isLowMemberBalance(250000, 1000000)).toBe(true);
    expect(isLowMemberBalance(250001, 1000000)).toBe(false);
    expect(isLowMemberBalance(12500, 50000)).toBe(true);
    expect(isLowMemberBalance(3086, 12345)).toBe(true);
    expect(isLowMemberBalance(3087, 12345)).toBe(false);
    expect(isLowMemberBalance(0, null)).toBe(false);
    expect(isLowMemberBalance(1, undefined)).toBe(false);
    expect(() => isLowMemberBalance(-1, 50000)).toThrow("无效");
    expect(() => isLowMemberBalance(1, 0)).toThrow("无效");
  });

  it("uses occurred service records and treats date-only follow-ups as due from the morning", () => {
    const now = new Date(2026, 2, 31, 8);
    const customer: Customer = {
      id: "c1", full_name: "虚构顾客", wechat_name: null, wechat_note: null, phone: null,
      discount_percent: null, balance_cents: 0, last_visit_at: new Date(2026, 0, 1, 8).toISOString(),
      notes: null, tags: [], preference: null, important_note: null, created_at: new Date(2025, 0, 1).toISOString()
    };
    const record: ReminderServiceRecord = {
      id: "r1", customer_id: customer.id, service_date: new Date(2026, 0, 1, 8).toISOString(),
      haircut_amount_cents: 100, perm_amount_cents: 0, color_amount_cents: 0, care_amount_cents: 0,
      other_amount_cents: 0, follow_up_at: new Date(2026, 2, 31, 12).toISOString()
    };
    const rules = { haircut: "60", perm: "", color: "", care: "" };
    const due = calculateDueReminders([customer], [
      record,
      { ...record, id: "duplicate" },
      { ...record, id: "future", service_date: new Date(2026, 3, 1, 8).toISOString() },
      { ...record, id: "later", follow_up_at: new Date(2026, 3, 1, 12).toISOString() }
    ], rules, null, now);
    expect(due).toHaveLength(1);
    expect(due[0].reasons).toEqual(["剪发已超过 60 天", `计划回访（${new Date(2026, 2, 31, 12).toLocaleDateString("zh-CN")}）`]);
    expect(calculateDueReminders([customer], [{ ...record, follow_up_completed_at: now.toISOString() }], rules, null, now)[0].reasons).toEqual(["剪发已超过 60 天"]);
    expect(calculateDueReminders([customer], [record], rules, 60, now)[0].reasons).toEqual(["超过 60 天未到店"]);
    expect(calculateDueReminders([customer], [{ ...record, service_date: new Date(2026, 3, 1, 8).toISOString() }], rules, null, now)).toEqual([]);
    expect(calculateDueReminders([customer], [record], { ...rules, haircut: "89" }, null, now)[0].reasons).toEqual([`计划回访（${new Date(2026, 2, 31, 12).toLocaleDateString("zh-CN")}）`]);
    expect(() => calculateDueReminders([customer], [{ ...record, service_date: "invalid" }], rules, null, now)).toThrow();
    expect(() => calculateDueReminders([customer], [{ ...record, follow_up_at: "invalid" }], rules, null, now)).toThrow();
    expect(() => calculateDueReminders([customer], [{ ...record, haircut_amount_cents: -1 }], rules, null, now)).toThrow();
  });

  it("summarizes recorded charges over local calendar periods without inventing history", () => {
    const now = new Date(2026, 2, 31, 12);
    const charge = (id: string, amount: number, date: Date) => ({ id, amount_cents: amount, created_at: date.toISOString() });
    const summary = summarizeMemberCharges([
      charge("earlier", 100, new Date(2025, 2, 31, 11)),
      charge("year", 150, new Date(2025, 2, 31, 12)),
      charge("before-six", 200, new Date(2025, 8, 30, 11)),
      charge("six", 1000, new Date(2025, 8, 30, 12)),
      charge("january", 2000, new Date(2026, 0, 5)),
      charge("month", 3000, new Date(2026, 2, 1)),
      charge("latest", 500, now),
      charge("future", 999, new Date(2026, 3, 1))
    ], now);
    expect(summary).toMatchObject({ monthCents: 3500, sixMonthsCents: 6500, yearCents: 6850, latest: { id: "latest" } });
    expect(summarizeMemberCharges([], now).latest).toBeNull();
    expect(() => summarizeMemberCharges([{ id: "bad", amount_cents: 100, created_at: "invalid" }], now)).toThrow();
  });

  it("totals recorded recharge methods through the requested time without inventing revenue", () => {
    const now = new Date(2026, 2, 20, 12);
    const row = (method: MemberRecharge["payment_method"], amount: number, when = now): MemberRecharge => ({
      id: method, user_id: "test-user", kind: "recharge", amount_cents: amount,
      payment_method: method, created_at: when.toISOString()
    });
    expect(summarizeMonthlyRecharges([
      row("cash", 100), row("wechat", 250), row("other", 75), row("manual", 25),
      row("cash", 1000, new Date(2026, 2, 20, 13))
    ], now)).toEqual({ cash: 100, wechat: 250, other: 100, total: 450 });
    expect(summarizeMonthlyRecharges([], now)).toEqual({ cash: 0, wechat: 0, other: 0, total: 0 });
    expect(() => summarizeMonthlyRecharges([row("cash", -1)], now)).toThrow("无效");
    expect(() => summarizeMonthlyRecharges([{ ...row("cash", 1), created_at: "invalid" }], now)).toThrow("无效");
    expect(() => summarizeMonthlyRecharges([{ ...row("cash", 1), payment_method: "member_balance" as MemberRecharge["payment_method"] }], now)).toThrow("无效");
    expect(() => summarizeMonthlyRecharges([row("cash", Number.MAX_SAFE_INTEGER), row("cash", 1)], now)).toThrow("安全范围");
  });

  it("calculates visit frequency from distinct recorded local days", () => {
    const day = (year: number, month: number, date: number, hour = 12) => ({ service_date: new Date(year, month - 1, date, hour).toISOString() });
    const now = new Date(2026, 2, 1, 23);
    expect(summarizeServiceVisits([day(2026, 1, 1), day(2026, 1, 1, 18), day(2026, 1, 31), day(2026, 2, 20), day(2026, 3, 2)], now))
      .toEqual({ visitDays: 3, averageIntervalDays: 25 });
    expect(summarizeServiceVisits([day(2026, 1, 1)], now).averageIntervalDays).toBeNull();
    expect(() => summarizeServiceVisits([{ service_date: "invalid" }], now)).toThrow();
  });

  it("summarizes only recorded service-category amounts, including other services", () => {
    const now = new Date("2026-12-22T00:00:00Z");
    const record = {
      service_date: "2026-12-01T00:00:00Z",
      haircut_amount_cents: 5000,
      perm_amount_cents: 15000,
      color_amount_cents: 10000,
      care_amount_cents: 0,
      other_amount_cents: 10000
    };
    expect(summarizeServiceCategories([record, { ...record, service_date: "2027-01-01T00:00:00Z" }], now))
      .toEqual({ haircut: 5000, perm: 15000, color: 10000, care: 0, other: 10000, total: 40000 });
    expect(() => summarizeServiceCategories([{ ...record, haircut_amount_cents: -1 }], now)).toThrow();
    expect(() => summarizeServiceCategories([{ ...record, haircut_amount_cents: Number.MAX_SAFE_INTEGER }], now)).toThrow();
  });

  it("counts category days from standard names or amounts without guessing other names", () => {
    const now = new Date(2026, 2, 31, 12);
    const record = {
      service_date: new Date(2026, 2, 1, 9).toISOString(),
      services: [],
      haircut_amount_cents: 5000,
      perm_amount_cents: 0,
      color_amount_cents: 10000,
      care_amount_cents: 0,
      other_amount_cents: 0
    };
    const summary = summarizeCustomerServiceCategories([
      record,
      { ...record, service_date: new Date(2026, 2, 1, 20).toISOString(), perm_amount_cents: 100 },
      { ...record, service_date: new Date(2026, 2, 2, 9).toISOString(), color_amount_cents: 0 },
      { ...record, service_date: new Date(2026, 2, 3, 9).toISOString(), services: ["烫发、护理", "补染"], haircut_amount_cents: 0, color_amount_cents: 0 },
      { ...record, service_date: new Date(2026, 2, 3, 10).toISOString(), services: ["其他；护理"], haircut_amount_cents: 0, color_amount_cents: 0 },
      { ...record, service_date: new Date(2026, 3, 1, 9).toISOString(), services: ["其他"], care_amount_cents: 100 }
    ], now);
    expect(summary.days).toEqual({ haircut: 2, perm: 2, color: 1, care: 1, other: 1 });
    expect(summary.total).toBe(35100);
    expect(summarizeCustomerServiceCategories([], now).days.haircut).toBe(0);
    expect(() => summarizeCustomerServiceCategories([{ ...record, service_date: "invalid" }], now)).toThrow();
    expect(() => summarizeCustomerServiceCategories([{ ...record, haircut_amount_cents: -1 }], now)).toThrow();
  });

  it("calculates a discount without floating-point currency", () => {
    expect(calculateDiscountedCents(128000, 60)).toBe(76800);
    expect(formatMoney(76800)).toBe("¥768.00");
    expect(() => calculateDiscountedCents(-1, 60)).toThrow(RangeError);
    expect(() => calculateDiscountedCents(1000, 101)).toThrow(RangeError);
  });

  it("uses the member discount for discount cards and full price for original-price cards", () => {
    for (const [card, percent] of [["discount_1500", 80], ["discount_3000", 70], ["discount_5000", 60], ["discount_10000", 50]] as const) {
      expect(calculateDiscountedCents(10000, effectiveMemberDiscount(card, percent))).toBe(percent * 100);
    }
    expect(calculateDiscountedCents(10000, effectiveMemberDiscount("original_price", 60))).toBe(10000);
    expect(effectiveMemberDiscount("other", 65)).toBe(65);
  });

  it("parses service amounts as integer cents and rejects invalid precision", () => {
    expect(parseAmountToCents("1280")).toBe(128000);
    expect(parseAmountToCents("12.3")).toBe(1230);
    expect(parseAmountToCents("12.34")).toBe(1234);
    expect(parseAmountToCents("90071992547409.91")).toBe(9007199254740991);
    expect(parseAmountToCents("90071992547409.92")).toBeNull();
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

  it("moves between local appointment days across months, leap days and years", () => {
    expect(shiftAppointmentDay("2024-03-01", -1)).toBe("2024-02-29");
    expect(shiftAppointmentDay("2025-02-28", 1)).toBe("2025-03-01");
    expect(shiftAppointmentDay("2026-12-31", 1)).toBe("2027-01-01");
    expect(shiftAppointmentDay("2026-03-08", 1)).toBe("2026-03-09");
    expect(() => shiftAppointmentDay("", 1)).toThrow("预约日期无效");
    expect(() => shiftAppointmentDay("2026-02-30", 1)).toThrow("预约日期无效");
  });

  it("classifies arrival more than five minutes early or late", () => {
    expect(appointmentArrivalTiming("2026-01-01T10:00:00Z", "2026-01-01T09:54:00Z")).toBe("early");
    expect(appointmentArrivalTiming("2026-01-01T10:00:00Z", "2026-01-01T10:05:00Z")).toBe("on_time");
    expect(appointmentArrivalTiming("2026-01-01T10:00:00Z", "2026-01-01T10:06:00Z")).toBe("late");
  });

  it("parses a spoken new-member command without saving or charging", () => {
    expect(parseTextAssistantCommand("帮我新增一个会员，小张，大小的小，弓长张的张，充值5000元，6折")).toMatchObject({
      type: "create_customer",
      fullName: "小张",
      discountPercent: 60,
      rechargeAmountCents: 500000
    });
    expect(parseTextAssistantCommand("帮我新增会员，小王，6折")).toMatchObject({
      type: "create_customer",
      fullName: "小王",
      discountPercent: 60,
      rechargeAmountCents: null
    });
  });

  it("preserves decimal discounts and rejects ambiguous discount phrases", () => {
    expect(parseTextAssistantCommand("新增会员小张，6.5折")).toMatchObject({ discountPercent: 65 });
    expect(parseTextChargeCommand("林小满今天烫发1280元，6.5折")?.discountPercent).toBe(65);
    expect(parseTextAssistantCommand("新增会员小张，6.55折")).toBeNull();
    expect(parseTextChargeCommand("林小满今天烫发1280元，六点五折")).toBeNull();
    expect(parseTextChargeCommand("林小满今天烫发1280元，六折或七折")).toBeNull();
  });

  it("parses overdue-customer requests into day thresholds", () => {
    expect(parseTextAssistantCommand("帮我看一下超过两个月没来的客人有哪些")).toMatchObject({
      type: "overdue_customers",
      days: 60
    });
  });

  it("parses a supported voice charge into a confirmation preview", () => {
    expect(parseTextChargeCommand("今天林小满过来烫发1280元，六折，会员卡扣款")).toMatchObject({
      customerName: "林小满",
      serviceName: "烫发",
      originalCents: 128000,
      discountPercent: 60,
      amountCents: 76800
    });
  });

  it("refuses ambiguous multi-item, special-price, and incomplete commands", () => {
    expect(parseTextChargeCommand("今天林小满烫发1280元，另外护理198元，六折")).toBeNull();
    expect(parseTextChargeCommand("林小满烫发1280元，六折，护理不打折")).toBeNull();
    expect(parseTextChargeCommand("林小满烫发1280元")).toBeNull();
  });
});
