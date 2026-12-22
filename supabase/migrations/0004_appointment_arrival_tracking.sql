alter table public.appointments
  add column actual_arrived_at timestamptz,
  add column cancelled_at timestamptz,
  add column no_show_at timestamptz,
  add column status_changed_at timestamptz not null default now();

create index appointments_customer_history_idx
  on public.appointments (user_id, customer_id, starts_at desc);
