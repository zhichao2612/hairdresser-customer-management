const tableNames = ["customers", "ledger_transactions", "service_records", "appointments", "follow_up_tasks", "service_follow_up_history"] as const;
type TableName = typeof tableNames[number];
type Row = Record<string, unknown>;
const memberCardTypes = new Set(["discount_1500", "discount_3000", "discount_5000", "discount_10000", "other", "original_price", "bonus_500", "haircut_count"]);
const fixedMemberCardAmounts = new Map([
  ["discount_1500", 150000n],
  ["discount_3000", 300000n],
  ["discount_5000", 500000n],
  ["discount_10000", 1000000n],
  ["bonus_500", 50000n]
]);

export interface TextBackup {
  version: 1;
  user_id: string;
  exported_at: string;
  tables: Record<TableName, Row[]>;
}

export interface BackupSummary {
  exportedAt: string;
  counts: Record<TableName, number>;
  inconsistentBalances: number;
}

function object(value: unknown): value is Row {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function cents(value: unknown): bigint {
  if (typeof value !== "string" || !/^-?\d+$/.test(value)) throw new Error("备份中的金额格式无效。");
  return BigInt(value);
}

function cardCents(value: unknown): bigint {
  if (typeof value === "number" && Number.isSafeInteger(value)) return BigInt(value);
  return cents(value);
}

export function validateTextBackup(value: unknown, expectedUserId?: string): { backup: TextBackup; summary: BackupSummary } {
  if (!object(value) || value.version !== 1 || typeof value.user_id !== "string" || !value.user_id
    || (expectedUserId !== undefined && value.user_id !== expectedUserId)
    || typeof value.exported_at !== "string" || !Number.isFinite(Date.parse(value.exported_at))
    || !object(value.tables)) throw new Error("备份格式或账号不正确。");
  const userId = value.user_id;
  const tables = {} as Record<TableName, Row[]>;
  const counts = {} as Record<TableName, number>;
  for (const name of tableNames) {
    const records = value.tables[name];
    if (!Array.isArray(records)) throw new Error(`备份缺少 ${name} 数据。`);
    const ids = new Set<string>();
    for (const row of records) {
      if (!object(row) || typeof row.id !== "string" || !row.id || ids.has(row.id) || row.user_id !== userId) {
        throw new Error(`备份中的 ${name} 记录无法核对。`);
      }
      ids.add(row.id);
    }
    tables[name] = records;
    counts[name] = records.length;
  }
  const customers = new Map(tables.customers.map((row) => [row.id, row]));
  const services = new Set(tables.service_records.map((row) => row.id));
  const deltas = new Map<unknown, bigint>();
  for (const name of ["ledger_transactions", "service_records", "appointments", "follow_up_tasks"] as const) {
    for (const row of tables[name]) {
      if (!(name === "appointments" && row.customer_id === null) && !customers.has(row.customer_id)) {
        throw new Error("备份中的记录与顾客关联不完整。");
      }
    }
  }
  for (const row of tables.ledger_transactions) {
    cents(row.amount_cents);
    cents(row.balance_after_cents);
    deltas.set(row.customer_id, (deltas.get(row.customer_id) ?? 0n) + cents(row.balance_delta_cents));
  }
  for (const row of tables.service_records) {
    for (const field of ["haircut_amount_cents", "perm_amount_cents", "color_amount_cents", "care_amount_cents", "other_amount_cents"]) cents(row[field]);
  }
  for (const row of tables.service_follow_up_history) {
    if (!services.has(row.service_record_id)) throw new Error("备份中的回访历史与服务记录关联不完整。");
  }
  let inconsistentBalances = 0;
  for (const row of tables.customers) {
    if (cents(row.balance_cents) !== (deltas.get(row.id) ?? 0n)) inconsistentBalances++;
    if (row.member_card_type !== undefined && row.member_card_type !== null) {
      if (typeof row.member_card_type !== "string" || !memberCardTypes.has(row.member_card_type)) {
        throw new Error("备份中的会员卡类型无效。");
      }
      const amount = row.member_card_amount_cents === null || row.member_card_amount_cents === undefined
        ? null
        : cardCents(row.member_card_amount_cents);
      if (amount !== null && amount <= 0n) throw new Error("备份中的办卡金额无效。");
      const fixedAmount = fixedMemberCardAmounts.get(row.member_card_type);
      if (fixedAmount !== undefined && amount !== fixedAmount) {
        throw new Error("备份中的固定会员卡金额无效。");
      }
      const total = row.haircut_count_total;
      const remaining = row.haircut_count_remaining;
      if (row.member_card_type === "haircut_count") {
        if (amount === null || typeof total !== "number" || !Number.isInteger(total) || total <= 0
          || typeof remaining !== "number" || !Number.isInteger(remaining) || remaining < 0 || remaining > total) {
          throw new Error("备份中的剪发次卡资料无效。");
        }
      } else if (total !== null && total !== undefined || remaining !== null && remaining !== undefined) {
        throw new Error("备份中的剪发次数与会员卡类型不匹配。");
      }
    } else if (row.member_card_type === null
      && (row.member_card_amount_cents !== null && row.member_card_amount_cents !== undefined
        || row.haircut_count_total !== null && row.haircut_count_total !== undefined
        || row.haircut_count_remaining !== null && row.haircut_count_remaining !== undefined)) {
      throw new Error("备份中的会员卡资料不完整。");
    }
  }
  return {
    backup: { version: 1, user_id: userId, exported_at: value.exported_at, tables },
    summary: { exportedAt: value.exported_at, counts, inconsistentBalances }
  };
}

const iterations = 310000;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

function encode(bytes: Uint8Array): string {
  let result = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    result += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(result);
}

function decode(value: unknown): Uint8Array<ArrayBuffer> {
  if (typeof value !== "string" || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(value)) {
    throw new Error("备份文件格式无效。");
  }
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
}

async function deriveKey(password: string, salt: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  const key = await crypto.subtle.importKey("raw", encoder.encode(password), "PBKDF2", false, ["deriveKey"]);
  return crypto.subtle.deriveKey({ name: "PBKDF2", hash: "SHA-256", salt, iterations }, key, { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function encryptTextBackup(backup: TextBackup, password: string): Promise<string> {
  if (password.length < 12) throw new Error("备份密码至少需要 12 个字符。");
  validateTextBackup(backup);
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const key = await deriveKey(password, salt);
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, encoder.encode(JSON.stringify(backup)));
  return JSON.stringify({ format: "hairdresser-text-backup", version: 1, kdf: "PBKDF2-SHA256", iterations, cipher: "AES-256-GCM", salt: encode(salt), iv: encode(iv), data: encode(new Uint8Array(encrypted)) });
}

export async function decryptTextBackup(file: string, password: string): Promise<{ backup: TextBackup; summary: BackupSummary }> {
  let envelope: unknown;
  try {
    envelope = JSON.parse(file);
  } catch {
    throw new Error("备份文件不是有效的 JSON 文件。");
  }
  if (!object(envelope) || envelope.format !== "hairdresser-text-backup" || envelope.version !== 1
    || envelope.kdf !== "PBKDF2-SHA256" || envelope.iterations !== iterations || envelope.cipher !== "AES-256-GCM") {
    throw new Error("备份文件格式或版本不受支持。");
  }
  const salt = decode(envelope.salt);
  const iv = decode(envelope.iv);
  const data = decode(envelope.data);
  if (salt.length !== 16 || iv.length !== 12 || data.length < 16) throw new Error("备份文件不完整。");
  const key = await deriveKey(password, salt);
  let plaintext: ArrayBuffer;
  try {
    plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv }, key, data);
  } catch {
    throw new Error("密码不正确或备份文件已损坏。");
  }
  try {
    return validateTextBackup(JSON.parse(decoder.decode(plaintext)));
  } catch (reason) {
    if (reason instanceof SyntaxError || reason instanceof TypeError) throw new Error("解密后的备份格式无效。");
    throw reason;
  }
}
