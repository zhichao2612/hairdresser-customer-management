export interface Customer {
  id: string;
  customer_type?: "member" | "non_member";
  member_card_type?: MemberCardType | null;
  member_card_amount_cents?: number | null;
  member_card_opened_date?: string | null;
  haircut_count_total?: number | null;
  haircut_count_remaining?: number | null;
  full_name: string;
  wechat_name: string | null;
  wechat_note: string | null;
  phone: string | null;
  discount_percent: number | null;
  balance_cents: number;
  last_visit_at: string | null;
  notes: string | null;
  tags: string[];
  preference: string | null;
  important_note: string | null;
  created_at: string;
  updated_at?: string;
  follow_up_date?: string | null;
  follow_up_note?: string | null;
}

export interface NewCustomer {
  member_card_type?: MemberCardType;
  member_card_amount_cents?: number | null;
  member_card_opened_date?: string | null;
  haircut_count_total?: number | null;
  haircut_count_remaining?: number | null;
  full_name: string;
  wechat_name: string | null;
  wechat_note: string | null;
  phone: string | null;
  discount_percent: number | null;
  notes: string | null;
  preference: string | null;
  important_note: string | null;
  follow_up_date?: string | null;
  follow_up_note?: string | null;
}

export type MemberCardType =
  | "discount_1500"
  | "discount_3000"
  | "discount_5000"
  | "discount_10000"
  | "other"
  | "original_price"
  | "bonus_500"
  | "haircut_count";

export interface ServiceRecord {
  id: string;
  user_id: string;
  customer_id: string;
  service_date: string;
  services: string[];
  notes: string | null;
  hair_type: string | null;
  hair_volume: string | null;
  scalp_condition: string | null;
  style_preferences: string | null;
  perm_rod: string | null;
  perm_product: string | null;
  softening_minutes: number | null;
  heat_minutes: number | null;
  color_formula: string | null;
  peroxide_strength: string | null;
  treatment: string | null;
  operation_notes: string | null;
  result_feedback: string | null;
  next_service_advice: string | null;
  haircut_amount_cents: number;
  perm_amount_cents: number;
  color_amount_cents: number;
  care_amount_cents: number;
  other_amount_cents: number;
  follow_up_at: string | null;
  follow_up_completed_at?: string | null;
  follow_up_started_at?: string | null;
  follow_up_summary?: string | null;
  follow_up_request_id?: string | null;
  next_perm_at: string | null;
  next_color_at: string | null;
  created_at: string;
}

export type NewServiceRecord = Omit<ServiceRecord, "id" | "user_id" | "customer_id" | "created_at" | "follow_up_completed_at" | "follow_up_started_at" | "follow_up_summary" | "follow_up_request_id">;

export interface MemberCharge {
  id: string;
  amount_cents: number;
  created_at: string;
}

export interface MemberRecharge {
  id: string;
  user_id: string;
  kind: "recharge";
  amount_cents: number;
  payment_method: "cash" | "wechat" | "other" | "manual";
  created_at: string;
}

export interface FollowUpHistory {
  id: string;
  due_at: string;
  started_at: string;
  completed_at: string;
  summary: string | null;
}

export interface ReminderServiceRecord {
  id: string;
  customer_id: string;
  service_date: string;
  haircut_amount_cents: number;
  perm_amount_cents: number;
  color_amount_cents: number;
  care_amount_cents: number;
  other_amount_cents: number;
  follow_up_at: string | null;
  follow_up_completed_at?: string | null;
}

export const appointmentStatuses = ["pending", "confirmed", "arrived", "in_service", "completed", "cancelled", "rescheduled", "no_show"] as const;
export type AppointmentStatus = typeof appointmentStatuses[number];

export interface Appointment {
  id: string;
  user_id: string;
  customer_id: string | null;
  customer_name: string;
  starts_at: string;
  ends_at: string;
  services: string[];
  status: AppointmentStatus;
  special_request: string | null;
  note: string | null;
  actual_arrived_at: string | null;
  cancelled_at: string | null;
  no_show_at: string | null;
  status_changed_at: string;
  created_at: string;
}

export interface NewAppointment {
  customer_id: string;
  customer_name: string;
  starts_at: string;
  ends_at: string;
  services: string[];
  special_request: string | null;
  note: string | null;
}

export type NewGuestAppointment = Omit<NewAppointment, "customer_id">;

export type LedgerKind = "recharge" | "charge";
export type PaymentMethod = "member_balance" | "cash" | "wechat" | "other" | "manual";

export interface TextChargePreview {
  kind: "charge";
  customerName: string;
  serviceName: string;
  originalCents: number;
  discountPercent: number;
  amountCents: number;
  sourceText: string;
}

export type TextAssistantCommand =
  | {
    type: "create_customer";
    fullName: string;
    discountPercent: number | null;
    rechargeAmountCents: number | null;
    sourceText: string;
  }
  | {
    type: "overdue_customers";
    days: number | null;
    sourceText: string;
  };
