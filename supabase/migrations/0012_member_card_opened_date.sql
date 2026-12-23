alter table public.customers
  add column if not exists member_card_opened_date date;
