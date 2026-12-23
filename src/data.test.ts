import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PendingTransaction } from "./db";

const mocks = vi.hoisted(() => ({
  pending: new Map<string, PendingTransaction>(),
  rpc: vi.fn(),
  from: vi.fn(),
  bulkPut: vi.fn(),
  put: vi.fn(),
  cachedCustomers: vi.fn(),
  list: vi.fn(),
  createSignedUrl: vi.fn()
}));

vi.mock("./db", () => ({
  customerCache: {
    pendingTransactions: {
      get: async (key: string) => mocks.pending.get(key),
      add: async (value: PendingTransaction) => { mocks.pending.set(value.idempotency_key, value); },
      delete: async (key: string) => { mocks.pending.delete(key); },
      where: () => ({
        equals: (key: string | string[]) => ({
          first: async () => Array.isArray(key) ? [...mocks.pending.values()].find((item) => item.user_id === key[0] && item.customer_id === key[1]) : undefined,
          count: async () => [...mocks.pending.values()].filter((item) => item.user_id === key).length
        })
      })
    },
    customers: {
      get: async () => undefined,
      put: mocks.put,
      bulkPut: mocks.bulkPut,
      where: () => ({ equals: () => ({ toArray: mocks.cachedCustomers }) })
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
    from: mocks.from,
    storage: { from: () => ({ list: mocks.list, createSignedUrl: mocks.createSignedUrl }) }
  }
}));

import { applyLedgerTransaction, completeServiceFollowUp, createCustomer, createGuestAppointment, exportTextBackup, getCustomerMediaUrl, listCustomerMedia, loadAppointmentsForDay, loadCustomerAppointments, loadCustomerCharges, loadCustomerFollowUpHistory, loadCustomers, loadMonthlyRecharges, loadReminderRecordsWithStatus, loadReminderServiceRecords, loadServiceRecords, restoreTextBackup, updateAppointmentStatus, updateCustomer } from "./data";

describe("member card opening date", () => {
  const input = {
    full_name: "虚构顾客", wechat_name: null, wechat_note: null, phone: null, discount_percent: 80,
    notes: null, preference: null, important_note: null, member_card_opened_date: "2020-02-29"
  };
  beforeEach(() => {
    mocks.from.mockReset();
    mocks.put.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { onLine: true });
  });

  it("saves a historical opening date and reports a missing database migration", async () => {
    const query = {
      insert: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValueOnce({ data: { id: "c1", ...input }, error: null })
        .mockResolvedValueOnce({ data: null, error: { code: "PGRST204", message: "member_card_opened_date missing" } })
    };
    mocks.from.mockReturnValue(query);
    await expect(createCustomer(input)).resolves.toMatchObject({ member_card_opened_date: "2020-02-29" });
    expect(query.insert).toHaveBeenCalledWith({ ...input, user_id: "test-user" });
    await expect(createCustomer(input)).rejects.toThrow("0012");
  });

  it("guards edits and clearing of opening dates against stale customer data", async () => {
    const query = {
      update: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), select: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValueOnce({ data: { id: "c1", ...input }, error: null })
        .mockResolvedValueOnce({ data: { id: "c1", ...input, member_card_opened_date: null }, error: null })
        .mockResolvedValueOnce({ data: null, error: { code: "PGRST116", message: "no rows" } })
    };
    mocks.from.mockReturnValue(query);
    await expect(updateCustomer("c1", input, "version")).resolves.toMatchObject({ member_card_opened_date: "2020-02-29" });
    expect(query.eq).toHaveBeenCalledWith("updated_at", "version");
    await expect(updateCustomer("c1", { ...input, member_card_opened_date: null }, "version")).resolves.toMatchObject({ member_card_opened_date: null });
    expect(query.update).toHaveBeenLastCalledWith({ ...input, member_card_opened_date: null });
    await expect(updateCustomer("c1", { ...input, member_card_opened_date: null }, "version")).rejects.toThrow("已改变或无法访问");
    await expect(updateCustomer("c1", input)).rejects.toThrow("重新读取顾客资料");
  });
});

describe("creating members with a transferred balance", () => {
  const input = {
    full_name: "虚构顾客", wechat_name: null, wechat_note: null, phone: null, discount_percent: 80,
    notes: null, preference: null, important_note: null, member_card_type: "discount_1500" as const,
    member_card_amount_cents: 150000
  };
  beforeEach(() => {
    mocks.rpc.mockReset();
    mocks.put.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { onLine: true });
  });

  it("creates the member and opening balance in one request, reusing the request id", async () => {
    mocks.rpc.mockResolvedValue({ data: { id: "c1", user_id: "test-user", balance_cents: 12345 }, error: null });
    const opening = { cents: 12345, requestId: "request" };
    await expect(createCustomer(input, opening)).resolves.toMatchObject({ balance_cents: 12345 });
    await createCustomer(input, opening);
    expect(mocks.rpc).toHaveBeenCalledTimes(2);
    expect(mocks.rpc).toHaveBeenCalledWith("create_member_with_opening_balance", {
      p_customer: input, p_opening_balance_cents: 12345, p_request_id: "request"
    });
  });

  it("reports missing migration and uncertain results without claiming success", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "missing function" } })
      .mockRejectedValueOnce(new Error("network"))
      .mockResolvedValueOnce({ data: { id: "c1", user_id: "test-user", balance_cents: 0 }, error: null })
      .mockResolvedValueOnce({ data: { id: "c1", user_id: "other-user", balance_cents: 12345 }, error: null });
    const opening = { cents: 12345, requestId: "request" };
    await expect(createCustomer(input, opening)).rejects.toThrow("0013");
    await expect(createCustomer(input, opening)).rejects.toThrow("保持资料不变重试");
    await expect(createCustomer(input, opening)).rejects.toThrow("保存结果未确认");
    await expect(createCustomer(input, opening)).rejects.toThrow("保存结果未确认");
    await expect(createCustomer(input, { ...opening, cents: -1 })).rejects.toThrow("余额无效");
  });
});

describe("text backup export", () => {
  beforeEach(() => {
    mocks.pending.clear();
    mocks.rpc.mockReset();
    vi.stubGlobal("navigator", { onLine: true });
  });

  it("only accepts a complete snapshot for the signed-in user and reports missing migration", async () => {
    const snapshot = {
      version: 1, user_id: "test-user", exported_at: "2026-01-01T00:00:00Z",
      tables: { customers: [], ledger_transactions: [], service_records: [], appointments: [], follow_up_tasks: [], service_follow_up_history: [] }
    };
    mocks.rpc.mockResolvedValueOnce({ data: snapshot, error: null })
      .mockResolvedValueOnce({ data: { ...snapshot, user_id: "other" }, error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "missing function" } });
    await expect(exportTextBackup()).resolves.toEqual(snapshot);
    await expect(exportTextBackup()).rejects.toThrow("账号");
    await expect(exportTextBackup()).rejects.toThrow("0009");
  });

  it("refuses exports while a transaction is unresolved or the device is offline", async () => {
    mocks.pending.set("request", {
      idempotency_key: "request", user_id: "test-user", customer_id: "customer",
      kind: "recharge", amount_cents: 100, payment_method: "cash", note: "",
      original_amount_cents: null, applied_discount_percent: null, update_discount: false,
      discount_percent: null, created_at: "2026-01-01T00:00:00Z"
    });
    await expect(exportTextBackup()).rejects.toThrow("尚待核对");
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.pending.clear();
    vi.stubGlobal("navigator", { onLine: false });
    await expect(exportTextBackup()).rejects.toThrow("联网");
  });

  it("binds a restore to the displayed account and requires exact server counts", async () => {
    const backup = {
      version: 1 as const, user_id: "source-user", exported_at: "2026-01-01T00:00:00Z",
      tables: { customers: [{ id: "c", user_id: "source-user", balance_cents: "0" }], ledger_transactions: [], service_records: [], appointments: [], follow_up_tasks: [], service_follow_up_history: [] }
    };
    const counts = { customers: 1, ledger_transactions: 0, service_records: 0, appointments: 0, follow_up_tasks: 0, service_follow_up_history: 0 };
    await expect(restoreTextBackup(backup, "other-account")).rejects.toThrow("账号已改变");
    expect(mocks.rpc).not.toHaveBeenCalled();
    mocks.rpc.mockResolvedValueOnce({ data: { restored: true, counts }, error: null })
      .mockResolvedValueOnce({ data: { restored: true, counts: { ...counts, customers: 0 } }, error: null })
      .mockRejectedValueOnce(new Error("network"));
    await expect(restoreTextBackup(backup, "test-user")).resolves.toBeUndefined();
    expect(mocks.rpc).toHaveBeenCalledWith("restore_text_backup", { p_backup: backup, p_expected_user_id: "test-user" });
    await expect(restoreTextBackup(backup, "test-user")).rejects.toThrow("切勿直接重复恢复");
    await expect(restoreTextBackup(backup, "test-user")).rejects.toThrow("切勿直接重复恢复");
  });

  it("blocks inconsistent balances and explains missing migration or a nonempty target", async () => {
    const backup = {
      version: 1 as const, user_id: "source-user", exported_at: "2026-01-01T00:00:00Z",
      tables: { customers: [{ id: "c", user_id: "source-user", balance_cents: "1" }], ledger_transactions: [], service_records: [], appointments: [], follow_up_tasks: [], service_follow_up_history: [] }
    };
    await expect(restoreTextBackup(backup, "test-user")).rejects.toThrow("余额与流水不一致");
    expect(mocks.rpc).not.toHaveBeenCalled();
    backup.tables.customers[0].balance_cents = "0";
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "missing function" } })
      .mockResolvedValueOnce({ data: null, error: { code: "P0001", message: "Restore requires an empty account" } });
    await expect(restoreTextBackup(backup, "test-user")).rejects.toThrow("0010");
    await expect(restoreTextBackup(backup, "test-user")).rejects.toThrow("已有数据");
  });
});

describe("follow-up information", () => {
  beforeEach(() => {
    mocks.from.mockReset();
    mocks.rpc.mockReset();
    mocks.put.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { onLine: true });
  });

  it("uses legacy reminder records only when the status column is missing", async () => {
    const pages = [
      { data: null, error: { code: "42703", message: "column follow_up_completed_at does not exist" } },
      { data: [{ id: "a" }], error: null },
      { data: [], error: null }
    ];
    const query = {
      select: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      gt: vi.fn().mockReturnThis(),
      then: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) =>
        Promise.resolve(pages.shift()).then(resolve, reject)
    };
    mocks.from.mockReturnValue(query);
    await expect(loadReminderRecordsWithStatus()).resolves.toEqual({ records: [{ id: "a" }], statusAvailable: false });
    expect(query.select).toHaveBeenCalledTimes(3);

    pages.push({ data: null, error: { code: "XX000", message: "network failure" } });
    await expect(loadReminderRecordsWithStatus()).rejects.toThrow("network failure");
  });

  it("confirms the exact service, due date and account before accepting completion", async () => {
    const due = "2026-03-01T12:00:00Z";
    const start = "2026-03-02T11:00:00Z";
    const result = { id: "record", customer_id: "customer", user_id: "test-user", follow_up_at: due, follow_up_completed_at: "2026-03-02T12:00:00Z", follow_up_started_at: start, follow_up_summary: "无", follow_up_request_id: "request" };
    mocks.rpc.mockResolvedValueOnce({ data: [result], error: null })
      .mockResolvedValueOnce({ data: [{ ...result, user_id: "other" }], error: null })
      .mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "not found" } });
    await expect(completeServiceFollowUp("customer", "record", due, start, " ", "request")).resolves.toMatchObject(result);
    expect(mocks.rpc).toHaveBeenCalledWith("complete_service_follow_up", { p_service_record_id: "record", p_expected_follow_up_at: due, p_started_at: start, p_summary: "无", p_request_id: "request" });
    await expect(completeServiceFollowUp("customer", "record", due, start, "", "request")).rejects.toThrow("服务器未返回有效回访状态");
    await expect(completeServiceFollowUp("customer", "record", due, start, "", "request")).rejects.toThrow("0008");
  });

  it("guards member follow-up edits against a stale profile", async () => {
    const input = {
      full_name: "虚构顾客", wechat_name: null, wechat_note: null, phone: null, discount_percent: null,
      notes: null, preference: null, important_note: null, follow_up_date: "2026-03-01", follow_up_note: "虚构备注"
    };
    const query = {
      update: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      single: vi.fn().mockResolvedValueOnce({ data: { id: "customer" }, error: null })
        .mockResolvedValueOnce({ data: null, error: { code: "PGRST116", message: "no rows" } })
    };
    mocks.from.mockReturnValue(query);
    await expect(updateCustomer("customer", input, "version")).resolves.toMatchObject({ id: "customer" });
    expect(query.eq).toHaveBeenCalledWith("user_id", "test-user");
    expect(query.eq).toHaveBeenCalledWith("updated_at", "version");
    expect(query.update).toHaveBeenCalledWith(input);
    await expect(updateCustomer("customer", input, "version")).rejects.toThrow("已改变或无法访问");
    await expect(updateCustomer("customer", input)).rejects.toThrow("重新读取顾客资料");
  });

  it("reads every page of the selected customer's history in completion order", async () => {
    const record = (id: string, completed: string) => ({
      id, user_id: "test-user", due_at: "2026-03-01T12:00:00Z", started_at: completed,
      completed_at: completed, summary: "虚构总结", service_records: { customer_id: "customer", user_id: "test-user" }
    });
    const pages = [
      { data: [record("a", "2026-03-02T12:00:00Z")], error: null },
      { data: [record("b", "2026-04-02T12:00:00Z")], error: null },
      { data: [], error: null }
    ];
    const query = {
      select: vi.fn().mockReturnThis(), overrideTypes: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(), gt: vi.fn().mockReturnThis(),
      then: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) => Promise.resolve(pages.shift()).then(resolve, reject)
    };
    mocks.from.mockReturnValue(query);
    expect((await loadCustomerFollowUpHistory("customer")).map((item) => item.id)).toEqual(["b", "a"]);
    expect(query.eq).toHaveBeenCalledWith("user_id", "test-user");
    expect(query.eq).toHaveBeenCalledWith("service_records.user_id", "test-user");
    expect(query.eq).toHaveBeenCalledWith("service_records.customer_id", "customer");
    expect(query.gt).toHaveBeenCalledWith("id", "a");
  });

  it("rejects foreign, malformed or incomplete history instead of showing a partial result", async () => {
    const record = {
      id: "a", user_id: "test-user", due_at: "2026-03-01T12:00:00Z",
      started_at: "2026-03-02T12:00:00Z", completed_at: "2026-03-02T12:00:00Z",
      summary: "无", service_records: { customer_id: "other", user_id: "test-user" }
    };
    const pages = [
      { data: [record], error: null }, { data: [], error: null },
      { data: [{ ...record, service_records: { customer_id: "customer", user_id: "test-user" }, completed_at: "bad" }], error: null },
      { data: [], error: null },
      { data: [record], error: null }, { data: null, error: { message: "network failure" } }
    ];
    const query = {
      select: vi.fn().mockReturnThis(), overrideTypes: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(), gt: vi.fn().mockReturnThis(),
      then: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) => Promise.resolve(pages.shift()).then(resolve, reject)
    };
    mocks.from.mockReturnValue(query);
    await expect(loadCustomerFollowUpHistory("customer")).rejects.toThrow("无法核对");
    await expect(loadCustomerFollowUpHistory("customer")).rejects.toThrow("无法核对");
    await expect(loadCustomerFollowUpHistory("customer")).rejects.toThrow("network failure");
  });
});

describe("monthly recharge reads", () => {
  beforeEach(() => {
    mocks.from.mockReset();
    vi.stubGlobal("navigator", { onLine: true });
  });

  function queryFor(pages: Array<{ data: unknown[] | null; error: { message: string } | null }>) {
    return {
      select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), gte: vi.fn().mockReturnThis(),
      lt: vi.fn().mockReturnThis(), gt: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      then: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) => Promise.resolve(pages.shift()).then(resolve, reject)
    };
  }

  const record = (id: string) => ({
    id, user_id: "test-user", kind: "recharge", amount_cents: 500,
    payment_method: "cash", created_at: new Date(2026, 2, 15, 12).toISOString()
  });
  const now = new Date(2026, 2, 20, 12);

  it("reads every page within local month boundaries and filters by account and kind", async () => {
    const query = queryFor([{ data: [record("a")], error: null }, { data: [record("b")], error: null }, { data: [], error: null }]);
    mocks.from.mockReturnValue(query);
    expect((await loadMonthlyRecharges(now)).map((row) => row.id)).toEqual(["a", "b"]);
    expect(query.eq).toHaveBeenCalledWith("user_id", "test-user");
    expect(query.eq).toHaveBeenCalledWith("kind", "recharge");
    expect(query.gte).toHaveBeenCalledWith("created_at", new Date(2026, 2, 1).toISOString());
    expect(query.lt).toHaveBeenCalledWith("created_at", new Date(2026, 3, 1).toISOString());
    expect(query.gt).toHaveBeenCalledWith("id", "a");
  });

  it("rejects foreign, wrong-kind, out-of-month, and incomplete reads", async () => {
    const query = queryFor([
      { data: [{ ...record("a"), user_id: "other" }], error: null }, { data: [], error: null },
      { data: [{ ...record("a"), kind: "charge" }], error: null }, { data: [], error: null },
      { data: [{ ...record("a"), created_at: new Date(2026, 3, 1).toISOString() }], error: null }, { data: [], error: null },
      { data: [record("a")], error: null }, { data: null, error: { message: "network failure" } }
    ]);
    mocks.from.mockReturnValue(query);
    await expect(loadMonthlyRecharges(now)).rejects.toThrow("无法核对");
    await expect(loadMonthlyRecharges(now)).rejects.toThrow("无法核对");
    await expect(loadMonthlyRecharges(now)).rejects.toThrow("无法核对");
    await expect(loadMonthlyRecharges(now)).rejects.toThrow("network failure");
  });

});

describe("appointment pagination", () => {
  beforeEach(() => {
    mocks.from.mockReset();
    vi.stubGlobal("navigator", { onLine: true });
  });

  function queryFor(pages: Array<{ data: unknown[] | null; error: { message: string } | null }>) {
    return {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      gte: vi.fn().mockReturnThis(),
      lt: vi.fn().mockReturnThis(),
      gt: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      then: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) =>
        Promise.resolve(pages.shift()).then(resolve, reject)
    };
  }

  it("reads every daily page and orders simultaneous appointments without dropping either", async () => {
    const query = queryFor([
      { data: [{ id: "a", starts_at: "2026-03-01T11:00:00Z" }], error: null },
      { data: [{ id: "b", starts_at: "2026-03-01T10:00:00Z" }, { id: "c", starts_at: "2026-03-01T10:00:00Z" }], error: null },
      { data: [], error: null }
    ]);
    mocks.from.mockReturnValue(query);
    const result = await loadAppointmentsForDay("2026-03-01");
    expect(result.map((appointment) => appointment.id)).toEqual(["b", "c", "a"]);
    expect(query.gt).toHaveBeenCalledWith("id", "a");
    expect(query.gte).toHaveBeenCalledWith("starts_at", new Date("2026-03-01T00:00:00").toISOString());
  });

  it("loads the full customer history in descending time order and reports incomplete reads", async () => {
    const record = (id: string, starts_at: string) => ({
      id, user_id: "test-user", customer_id: "customer", starts_at,
      actual_arrived_at: null, status: "pending", services: ["剪发"]
    });
    const query = queryFor([
      { data: [record("a", "2025-01-01T00:00:00Z")], error: null },
      { data: [record("b", "2026-01-01T00:00:00Z")], error: null },
      { data: [], error: null }
    ]);
    mocks.from.mockReturnValue(query);
    expect((await loadCustomerAppointments("customer")).map((appointment) => appointment.id)).toEqual(["b", "a"]);
    expect(query.eq).toHaveBeenCalledWith("user_id", "test-user");
    expect(query.eq).toHaveBeenCalledWith("customer_id", "customer");
    const failing = queryFor([{ data: [record("a", "2025-01-01T00:00:00Z")], error: null }, { data: null, error: { message: "network failure" } }]);
    mocks.from.mockReturnValue(failing);
    await expect(loadCustomerAppointments("customer")).rejects.toThrow("network failure");
  });

  it("rejects foreign, malformed or misattributed customer appointment history", async () => {
    const record = {
      id: "a", user_id: "test-user", customer_id: "customer", starts_at: "2026-01-01T00:00:00Z",
      actual_arrived_at: null, status: "pending", services: ["剪发"]
    };
    const query = queryFor([
      { data: [{ ...record, user_id: "other" }], error: null }, { data: [], error: null },
      { data: [{ ...record, customer_id: "other" }], error: null }, { data: [], error: null },
      { data: [{ ...record, actual_arrived_at: "invalid" }], error: null }, { data: [], error: null },
      { data: [{ ...record, status: "invalid" }], error: null }, { data: [], error: null },
      { data: [{ ...record, services: null }], error: null }, { data: [], error: null }
    ]);
    mocks.from.mockReturnValue(query);
    for (let index = 0; index < 5; index++) {
      await expect(loadCustomerAppointments("customer")).rejects.toThrow("无法核对");
    }
  });
});

describe("private customer media", () => {
  beforeEach(() => {
    mocks.list.mockReset();
    mocks.createSignedUrl.mockReset();
    vi.stubGlobal("navigator", { onLine: true });
  });

  it("returns no partial list on a failed later page", async () => {
    const page = Array.from({ length: 100 }, (_, i) => ({
      id: String(i), name: `2026-01-02_image_${i.toString(16).padStart(8, "0")}-aaaa-aaaa-aaaa-aaaaaaaaaaaa`, created_at: "2026-01-02"
    }));
    mocks.list.mockResolvedValueOnce({ data: page, error: null }).mockResolvedValueOnce({ data: null, error: { message: "network" } });
    await expect(listCustomerMedia("customer")).rejects.toThrow("network");
    expect(mocks.list).toHaveBeenCalledTimes(2);
  });

  it("explains an unconfigured storage bucket", async () => {
    mocks.list.mockResolvedValue({ data: null, error: { message: "Bucket not found" } });
    await expect(listCustomerMedia("customer")).rejects.toThrow("媒体存储尚未启用");
  });

  it("uses a short-lived signed URL for private media", async () => {
    mocks.createSignedUrl.mockResolvedValue({ data: { signedUrl: "https://example.test/fictional" }, error: null });
    const media = { name: "2026-01-02_video_aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa", kind: "video" as const };
    await expect(getCustomerMediaUrl("customer", media)).resolves.toBe("https://example.test/fictional");
    expect(mocks.createSignedUrl).toHaveBeenCalledWith(`test-user/customer/${media.name}`, 300);
  });
});

describe("non-member appointment creation", () => {
  const input = {
    customer_name: "测试顾客",
    starts_at: "2026-03-01T10:00:00Z",
    ends_at: "2026-03-01T11:00:00Z",
    services: ["剪发"],
    special_request: null,
    note: null
  };
  beforeEach(() => {
    mocks.rpc.mockReset();
    mocks.put.mockReset().mockResolvedValue(undefined);
    vi.stubGlobal("navigator", { onLine: true });
  });

  it("retries an uncertain request using the same key and payload", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { message: "network error" } })
      .mockResolvedValueOnce({ data: [{ customer: { id: "guest", customer_type: "non_member" }, appointment: { id: "appointment", customer_id: "guest" } }], error: null });
    await expect(createGuestAppointment(input, "request")).rejects.toThrow("结果未确认");
    await expect(createGuestAppointment(input, "request")).resolves.toMatchObject({ customer: { id: "guest" }, appointment: { id: "appointment" } });
    expect(mocks.rpc.mock.calls[0]).toEqual(mocks.rpc.mock.calls[1]);
  });

  it("explains the required migration and rejects incomplete responses", async () => {
    mocks.rpc.mockResolvedValueOnce({ data: null, error: { code: "PGRST202", message: "function not found" } })
      .mockResolvedValueOnce({ data: [{ customer: { id: "guest" } }], error: null });
    await expect(createGuestAppointment(input, "request")).rejects.toThrow("0005_non_member_appointments.sql");
    await expect(createGuestAppointment(input, "request")).rejects.toThrow("服务器未返回有效预约结果");
  });

  it("reports a cache failure without treating a saved appointment as failed", async () => {
    mocks.rpc.mockResolvedValue({ data: [{ customer: { id: "guest", customer_type: "non_member" }, appointment: { id: "appointment", customer_id: "guest" } }], error: null });
    mocks.put.mockRejectedValue(new Error("storage full"));
    await expect(createGuestAppointment(input, "request")).resolves.toMatchObject({
      appointment: { id: "appointment" },
      cacheWarning: expect.stringContaining("预约和档案已保存")
    });
  });
});

describe("customer charge loading", () => {
  beforeEach(() => {
    mocks.from.mockReset();
    mocks.bulkPut.mockReset();
    mocks.cachedCustomers.mockReset().mockResolvedValue([]);
    vi.stubGlobal("navigator", { onLine: true });
  });

  it("reads every page even when the server returns fewer rows than requested", async () => {
    const pages = [
      [{ id: "a", amount_cents: 500, created_at: "2026-01-01T00:00:00Z" }],
      [{ id: "b", amount_cents: 600, created_at: "2026-02-01T00:00:00Z" }],
      []
    ];
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      gt: vi.fn().mockReturnThis(),
      then: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) =>
        Promise.resolve({ data: pages.shift(), error: null }).then(resolve, reject)
    };
    mocks.from.mockReturnValue(query);
    await expect(loadCustomerCharges("customer")).resolves.toHaveLength(2);
    expect(query.eq).toHaveBeenCalledWith("kind", "charge");
    expect(query.eq).toHaveBeenCalledWith("payment_method", "member_balance");
    expect(query.gt).toHaveBeenCalledWith("id", "a");
    expect(query.gt).toHaveBeenCalledWith("id", "b");
  });

  it("reports a server failure rather than returning an incomplete total", async () => {
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      then: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) =>
        Promise.resolve({ data: null, error: { message: "network failure" } }).then(resolve, reject)
    };
    mocks.from.mockReturnValue(query);
    await expect(loadCustomerCharges("customer")).rejects.toThrow("network failure");
  });

  it("reads every reminder record across pages", async () => {
    const pages = [[{ id: "a" }], [{ id: "b" }], []];
    const query = {
      select: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      gt: vi.fn().mockReturnThis(),
      then: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) =>
        Promise.resolve({ data: pages.shift(), error: null }).then(resolve, reject)
    };
    mocks.from.mockReturnValue(query);
    await expect(loadReminderServiceRecords()).resolves.toEqual([{ id: "a" }, { id: "b" }]);
    expect(query.gt).toHaveBeenCalledWith("id", "a");
    expect(query.gt).toHaveBeenCalledWith("id", "b");
  });

  it("returns all service records in visit-date order", async () => {
    const record = (id: string, date: string) => ({
      id, user_id: "test-user", customer_id: "customer", service_date: date, services: ["剪发"],
      haircut_amount_cents: 0, perm_amount_cents: 0, color_amount_cents: 0, care_amount_cents: 0, other_amount_cents: 0
    });
    const pages = [
      [record("a", "2025-01-01")],
      [record("b", "2026-01-01")],
      []
    ];
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      gt: vi.fn().mockReturnThis(),
      then: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) =>
        Promise.resolve({ data: pages.shift(), error: null }).then(resolve, reject)
    };
    mocks.from.mockReturnValue(query);
    await expect(loadServiceRecords("customer")).resolves.toEqual([
      record("b", "2026-01-01"),
      record("a", "2025-01-01")
    ]);
    expect(query.eq).toHaveBeenCalledWith("user_id", "test-user");
    expect(query.eq).toHaveBeenCalledWith("customer_id", "customer");
  });

  it("rejects foreign, malformed or incomplete service records instead of displaying partial statistics", async () => {
    const record = {
      id: "a", user_id: "test-user", customer_id: "customer", service_date: "2026-01-01", services: ["剪发"],
      haircut_amount_cents: 0, perm_amount_cents: 0, color_amount_cents: 0, care_amount_cents: 0, other_amount_cents: 0
    };
    const pages = [
      { data: [{ ...record, user_id: "other" }], error: null }, { data: [], error: null },
      { data: [{ ...record, customer_id: "other" }], error: null }, { data: [], error: null },
      { data: [{ ...record, services: null }], error: null }, { data: [], error: null },
      { data: [record], error: null }, { data: null, error: { message: "network failure" } }
    ];
    const query = {
      select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(), gt: vi.fn().mockReturnThis(),
      then: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) =>
        Promise.resolve(pages.shift()).then(resolve, reject)
    };
    mocks.from.mockReturnValue(query);
    await expect(loadServiceRecords("customer")).rejects.toThrow("无法核对");
    await expect(loadServiceRecords("customer")).rejects.toThrow("无法核对");
    await expect(loadServiceRecords("customer")).rejects.toThrow("无法核对");
    await expect(loadServiceRecords("customer")).rejects.toThrow("network failure");
  });

  it("does not cache a partial customer list when a later page fails", async () => {
    const pages = [{ data: [{ id: "a" }], error: null }, { data: null, error: { message: "network failure" } }];
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      gt: vi.fn().mockReturnThis(),
      then: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) =>
        Promise.resolve(pages.shift()).then(resolve, reject)
    };
    mocks.from.mockReturnValue(query);
    await expect(loadCustomers()).rejects.toThrow("network failure");
    expect(mocks.bulkPut).not.toHaveBeenCalled();
  });

  it("scopes customer reads to the active account and rejects another account's records", async () => {
    const pages = [{ data: [{ id: "a", user_id: "another-user", created_at: "2026-01-01" }], error: null }, { data: [], error: null }];
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      limit: vi.fn().mockReturnThis(),
      gt: vi.fn().mockReturnThis(),
      then: (resolve: (value: unknown) => void, reject: (reason: unknown) => void) =>
        Promise.resolve(pages.shift()).then(resolve, reject)
    };
    mocks.from.mockReturnValue(query);
    await expect(loadCustomers()).rejects.toThrow("不属于当前账号");
    expect(query.eq).toHaveBeenCalledWith("user_id", "test-user");
    expect(mocks.bulkPut).not.toHaveBeenCalled();
  });
});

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
