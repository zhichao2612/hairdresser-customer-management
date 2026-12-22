import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingTransaction } from "./db";

const mocks = vi.hoisted(() => ({
  pending: new Map<string, PendingTransaction>(),
  rpc: vi.fn(),
  from: vi.fn()
}));

vi.mock("./db", () => ({
  customerCache: {
    pendingTransactions: {
      get: async (key: string) => mocks.pending.get(key),
      add: async (value: PendingTransaction) => { mocks.pending.set(value.idempotency_key, value); },
      delete: async (key: string) => { mocks.pending.delete(key); },
      where: () => ({
        equals: ([userId, customerId]: string[]) => ({
          first: async () => [...mocks.pending.values()].find((item) => item.user_id === userId && item.customer_id === customerId)
        })
      })
    },
    customers: {
      get: async () => undefined,
      put: async () => undefined
    }
  }
}));

vi.mock("./supabase", () => ({
  supabase: {
    auth: {
      getUser: async () => ({ data: { user: { id: "test-user" } }, error: null }),
      getSession: async () => ({ data: { session: { user: { id: "test-user" } } }, error: null })
    },
    rpc: mocks.rpc,
    from: mocks.from
  }
}));

import { applyLedgerTransaction, updateAppointmentStatus } from "./data";

describe("ledger retry safety", () => {
  beforeEach(() => {
    mocks.pending.clear();
    mocks.rpc.mockReset();
    mocks.from.mockReset();
    vi.stubGlobal("navigator", { onLine: true });
  });

  describe("appointment status changes", () => {
    beforeEach(() => {
      mocks.from.mockReset();
      vi.stubGlobal("navigator", { onLine: true });
    });

    it("only updates the status that was displayed and retains the cancellation timestamp", async () => {
      const query = {
        update: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        select: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({ data: { id: "appointment", status: "cancelled" }, error: null })
      };
      mocks.from.mockReturnValue(query);
      await expect(updateAppointmentStatus("appointment", "cancelled", "pending")).resolves.toMatchObject({ status: "cancelled" });
      expect(query.eq).toHaveBeenCalledWith("status", "pending");
      expect(query.update).toHaveBeenCalledWith(expect.objectContaining({ status: "cancelled", cancelled_at: expect.any(String) }));
    });

    it("reports a concurrent status change instead of overwriting it", async () => {
      const query = {
        update: vi.fn().mockReturnThis(),
        eq: vi.fn().mockReturnThis(),
        select: vi.fn().mockReturnThis(),
        maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null })
      };
      mocks.from.mockReturnValue(query);
      await expect(updateAppointmentStatus("appointment", "arrived", "pending")).rejects.toThrow("预约状态已变化");
    });
  });

  it("retries an uncertain transaction with the same details without creating a new request", async () => {
    mocks.rpc
      .mockResolvedValueOnce({ data: null, error: { message: "network error" } })
      .mockResolvedValueOnce({ data: [{ balance_cents: 40000, discount_percent: 60, applied: false }], error: null });
    const submit = () => applyLedgerTransaction("customer", "charge", 6000, "member_balance", "原价100元，六折", "request", false, true, 60, 10000, 60);
    await expect(submit()).rejects.toThrow("network error");
    expect(mocks.pending.size).toBe(1);
    await expect(submit()).resolves.toMatchObject({ balanceCents: 40000, discountPercent: 60, applied: false });
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.rpc.mock.calls[0]).toEqual(mocks.rpc.mock.calls[1]);
    expect(mocks.pending.size).toBe(0);
  });

  it("blocks changed contents while a transaction is awaiting verification", async () => {
    mocks.rpc.mockResolvedValue({ data: null, error: { message: "network error" } });
    await expect(applyLedgerTransaction("customer", "recharge", 50000, "wechat", "续费", "request")).rejects.toThrow("network error");
    await expect(applyLedgerTransaction("customer", "recharge", 60000, "wechat", "续费", "request")).rejects.toThrow("待核对交易内容与原请求不一致");
    expect(mocks.rpc).toHaveBeenCalledTimes(1);
  });

  it("retains a pending request when the server response is incomplete", async () => {
    mocks.rpc.mockResolvedValue({ data: [{ balance_cents: null, applied: true }], error: null });
    await expect(applyLedgerTransaction("customer", "recharge", 50000, "wechat", "", "request")).rejects.toThrow("服务器未返回有效交易结果");
    expect(mocks.pending.size).toBe(1);
    mocks.rpc.mockResolvedValue({ data: [{ balance_cents: 50000, applied: false }], error: null });
    await expect(applyLedgerTransaction("customer", "recharge", 50000, "wechat", "", "request")).rejects.toThrow("服务器未返回有效交易结果");
    expect(mocks.pending.size).toBe(1);
  });
});
