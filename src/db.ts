import Dexie, { type EntityTable } from "dexie";
import type { Customer, LedgerKind, PaymentMethod } from "./types";

export interface CachedCustomer extends Customer {
  cache_key: string;
  user_id: string;
}

export interface PendingTransaction {
  idempotency_key: string;
  user_id: string;
  customer_id: string;
  kind: LedgerKind;
  amount_cents: number;
  payment_method: PaymentMethod;
  note: string;
  original_amount_cents: number | null;
  applied_discount_percent: number | null;
  update_discount: boolean;
  discount_percent: number | null;
  created_at: string;
}

class CustomerCache extends Dexie {
  customers!: EntityTable<CachedCustomer, "cache_key">;
  pendingTransactions!: EntityTable<PendingTransaction, "idempotency_key">;

  constructor() {
    super("zhichao-customer-cache");
    this.version(1).stores({
      customers: "cache_key, user_id, full_name, wechat_name, last_visit_at",
      pendingTransactions: "idempotency_key, user_id, customer_id, [user_id+customer_id]"
    });
  }
}

export const customerCache = new CustomerCache();
