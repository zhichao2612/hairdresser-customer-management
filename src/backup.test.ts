import { describe, expect, it } from "vitest";
import { decryptTextBackup, encryptTextBackup, validateTextBackup } from "./backup";

function fictionalBackup() {
  const user_id = "fictional-user";
  return {
    version: 1,
    user_id,
    exported_at: "2026-01-01T00:00:00Z",
    tables: {
      customers: [{ id: "c1", user_id, full_name: "虚构顾客", balance_cents: "9007199254740993" }],
      ledger_transactions: [{ id: "l1", user_id, customer_id: "c1", amount_cents: "9007199254740993", balance_delta_cents: "9007199254740993", balance_after_cents: "9007199254740993" }],
      service_records: [{ id: "s1", user_id, customer_id: "c1", haircut_amount_cents: "0", perm_amount_cents: "0", color_amount_cents: "0", care_amount_cents: "0", other_amount_cents: "0" }],
      appointments: [{ id: "a1", user_id, customer_id: "c1" }],
      follow_up_tasks: [],
      service_follow_up_history: [{ id: "h1", user_id, service_record_id: "s1" }]
    }
  };
}

describe("encrypted text backup", () => {
  it("round trips all tables and large integer amounts without exposing plaintext", async () => {
    const data = fictionalBackup();
    const { backup } = validateTextBackup(data, "fictional-user");
    const encoded = await encryptTextBackup(backup, "fictional-password");
    expect(encoded).not.toContain("虚构顾客");
    const result = await decryptTextBackup(encoded, "fictional-password");
    expect(result.backup).toEqual(data);
    expect(result.summary.counts.customers).toBe(1);
    expect(result.summary.inconsistentBalances).toBe(0);
    await expect(decryptTextBackup(encoded, "incorrect-password")).rejects.toThrow("密码不正确或备份文件已损坏");
  });

  it("rejects modified ciphertext and unsupported or incomplete files", async () => {
    const encoded = await encryptTextBackup(validateTextBackup(fictionalBackup()).backup, "fictional-password");
    const envelope = JSON.parse(encoded);
    envelope.data = (envelope.data[0] === "A" ? "B" : "A") + envelope.data.slice(1);
    await expect(decryptTextBackup(JSON.stringify(envelope), "fictional-password")).rejects.toThrow("密码不正确或备份文件已损坏");
    await expect(decryptTextBackup('{"version":2}', "fictional-password")).rejects.toThrow("格式或版本");
    await expect(encryptTextBackup(validateTextBackup(fictionalBackup()).backup, "short")).rejects.toThrow("12");
  });

  it("rejects wrong owners, missing tables and broken references, and flags balance mismatches", () => {
    const data = fictionalBackup();
    expect(() => validateTextBackup(data, "someone-else")).toThrow("账号");
    expect(() => validateTextBackup({ ...data, tables: { ...data.tables, appointments: undefined } })).toThrow("缺少");
    expect(() => validateTextBackup({ ...data, tables: { ...data.tables, appointments: [{ id: "x", user_id: "fictional-user", customer_id: "missing" }] } })).toThrow("关联");
    const mismatch = { ...data, tables: { ...data.tables, customers: [{ ...data.tables.customers[0], balance_cents: "0" }] } };
    expect(validateTextBackup(mismatch).summary.inconsistentBalances).toBe(1);
  });

  it("validates optional member card and haircut count data", () => {
    const data = fictionalBackup();
    const customer = {
      ...data.tables.customers[0],
      member_card_type: "haircut_count",
      member_card_amount_cents: 50000,
      haircut_count_total: 10,
      haircut_count_remaining: 8
    };
    expect(validateTextBackup({ ...data, tables: { ...data.tables, customers: [customer] } }).summary.counts.customers).toBe(1);
    expect(() => validateTextBackup({
      ...data,
      tables: { ...data.tables, customers: [{ ...customer, haircut_count_remaining: 11 }] }
    })).toThrow("剪发次卡资料无效");
  });

  it("preserves opening dates while accepting backups made before the field existed", async () => {
    const old = fictionalBackup();
    expect(validateTextBackup(old).backup).toEqual(old);
    const withDate = {
      ...old,
      tables: { ...old.tables, customers: [{ ...old.tables.customers[0], member_card_opened_date: "2020-02-29" }] }
    };
    const encoded = await encryptTextBackup(validateTextBackup(withDate).backup, "fictional-password");
    expect((await decryptTextBackup(encoded, "fictional-password")).backup).toEqual(withDate);
  });
});
