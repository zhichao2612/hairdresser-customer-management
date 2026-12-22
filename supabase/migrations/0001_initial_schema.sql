create extension if not exists pgcrypto;

create table public.customers (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  full_name text not null check (length(trim(full_name)) between 1 and 80),
  wechat_name text,
  wechat_note text,
  phone text,
  discount_percent smallint check (discount_percent between 0 and 100),
  balance_cents bigint not null default 0 check (balance_cents >= 0),
  last_visit_at timestamptz,
  notes text,
  tags text[] not null default '{}',
  preference text,
  important_note text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, id)
);

create index customers_user_created_idx on public.customers (user_id, created_at desc);
create index customers_user_name_idx on public.customers (user_id, lower(full_name));

create table public.ledger_transactions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  customer_id uuid not null,
  kind text not null check (kind in ('recharge', 'charge', 'refund', 'reversal')),
  amount_cents bigint not null check (amount_cents > 0),
  balance_delta_cents bigint not null,
  balance_after_cents bigint not null check (balance_after_cents >= 0),
  payment_method text not null check (payment_method in ('member_balance', 'manual', 'cash', 'wechat', 'other')),
  idempotency_key uuid not null,
  note text,
  created_at timestamptz not null default now(),
  unique (user_id, idempotency_key),
  foreign key (user_id, customer_id) references public.customers(user_id, id) on delete restrict
);

create index ledger_customer_created_idx on public.ledger_transactions (user_id, customer_id, created_at desc);

create table public.service_records (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  customer_id uuid not null,
  service_date timestamptz not null default now(),
  services text[] not null default '{}',
  notes text,
  hair_type text,
  hair_volume text,
  scalp_condition text,
  style_preferences text,
  perm_rod text,
  perm_product text,
  softening_minutes integer check (softening_minutes is null or softening_minutes >= 0),
  heat_minutes integer check (heat_minutes is null or heat_minutes >= 0),
  color_formula text,
  peroxide_strength text,
  treatment text,
  operation_notes text,
  result_feedback text,
  next_service_advice text,
  created_at timestamptz not null default now(),
  foreign key (user_id, customer_id) references public.customers(user_id, id) on delete restrict
);

create index service_customer_date_idx on public.service_records (user_id, customer_id, service_date desc);

create table public.appointments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  customer_id uuid,
  customer_name text not null,
  starts_at timestamptz not null,
  ends_at timestamptz not null,
  services text[] not null default '{}',
  status text not null default 'pending' check (status in ('pending', 'confirmed', 'arrived', 'in_service', 'completed', 'cancelled', 'rescheduled', 'no_show')),
  special_request text,
  note text,
  created_at timestamptz not null default now(),
  check (ends_at > starts_at),
  foreign key (user_id, customer_id) references public.customers(user_id, id) on delete restrict
);

create index appointments_user_start_idx on public.appointments (user_id, starts_at);

create table public.follow_up_tasks (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  customer_id uuid not null,
  task_type text not null check (task_type in ('aftercare', 'invitation')),
  due_at timestamptz not null,
  status text not null default 'pending' check (status in ('pending', 'completed', 'snoozed', 'waiting_reply', 'booked', 'not_needed', 'needs_followup', 'feedback_issue')),
  service_name text,
  feedback text,
  note text,
  created_at timestamptz not null default now(),
  completed_at timestamptz,
  foreign key (user_id, customer_id) references public.customers(user_id, id) on delete cascade
);

create index follow_up_user_due_idx on public.follow_up_tasks (user_id, due_at, status);

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

create trigger customers_set_updated_at
before update on public.customers
for each row execute function public.set_updated_at();

create or replace function public.guard_customer_balance_write()
returns trigger
language plpgsql
as $$
begin
  if current_setting('app.member_ledger_write', true) = 'on' then
    return new;
  end if;
  if (tg_op = 'INSERT' and new.balance_cents <> 0)
    or (tg_op = 'UPDATE' and new.balance_cents is distinct from old.balance_cents) then
    raise exception 'Member balance can only be changed by a ledger transaction';
  end if;
  return new;
end;
$$;

create trigger customers_guard_balance
before insert or update on public.customers
for each row execute function public.guard_customer_balance_write();

alter table public.customers enable row level security;
alter table public.ledger_transactions enable row level security;
alter table public.service_records enable row level security;
alter table public.appointments enable row level security;
alter table public.follow_up_tasks enable row level security;

create policy "customers_select_own" on public.customers
for select to authenticated using (user_id = (select auth.uid()));
create policy "customers_insert_own" on public.customers
for insert to authenticated with check (user_id = (select auth.uid()));
create policy "customers_update_own" on public.customers
for update to authenticated using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
create policy "customers_delete_own" on public.customers
for delete to authenticated using (user_id = (select auth.uid()));

create policy "ledger_select_own" on public.ledger_transactions
for select to authenticated using (user_id = (select auth.uid()));
create policy "services_all_own" on public.service_records
for all to authenticated
using (user_id = (select auth.uid()))
with check (user_id = (select auth.uid()));
create policy "appointments_all_own" on public.appointments
for all to authenticated
using (user_id = (select auth.uid()))
with check (user_id = (select auth.uid()));
create policy "followups_all_own" on public.follow_up_tasks
for all to authenticated
using (user_id = (select auth.uid()))
with check (user_id = (select auth.uid()));

grant select, insert, update, delete on public.customers to authenticated;
grant select on public.ledger_transactions to authenticated;
grant select, insert, update, delete on public.service_records to authenticated;
grant select, insert, update, delete on public.appointments to authenticated;
grant select, insert, update, delete on public.follow_up_tasks to authenticated;
revoke all on public.customers, public.ledger_transactions, public.service_records, public.appointments, public.follow_up_tasks from anon;
revoke insert, update, delete, truncate on public.ledger_transactions from anon, authenticated;

create or replace function public.apply_member_transaction(
  p_customer_id uuid,
  p_kind text,
  p_amount_cents bigint,
  p_payment_method text,
  p_idempotency_key uuid,
  p_note text default null,
  p_confirm_duplicate boolean default false
)
returns table (transaction_id uuid, balance_cents bigint, applied boolean)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_customer public.customers%rowtype;
  v_prior public.ledger_transactions%rowtype;
  v_transaction_id uuid;
  v_delta bigint;
  v_balance bigint;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;
  if p_kind not in ('recharge', 'charge') then
    raise exception 'Unsupported transaction kind';
  end if;
  if p_amount_cents is null or p_amount_cents <= 0 then
    raise exception 'Amount must be greater than zero';
  end if;
  if p_payment_method not in ('member_balance', 'manual', 'cash', 'wechat', 'other') then
    raise exception 'Unsupported payment method';
  end if;
  if (p_kind = 'charge' and p_payment_method <> 'member_balance')
    or (p_kind = 'recharge' and p_payment_method = 'member_balance') then
    raise exception 'Payment method does not match transaction kind';
  end if;
  if p_idempotency_key is null then
    raise exception 'Idempotency key required';
  end if;

  select * into v_prior
  from public.ledger_transactions
  where user_id = v_user_id and idempotency_key = p_idempotency_key;

  if found then
    if v_prior.customer_id <> p_customer_id
      or v_prior.kind <> p_kind
      or v_prior.amount_cents <> p_amount_cents
      or v_prior.payment_method <> p_payment_method
      or coalesce(v_prior.note, '') <> coalesce(nullif(trim(p_note), ''), '') then
      raise exception 'Idempotency key was already used for a different transaction';
    end if;
    select c.balance_cents into v_balance
    from public.customers c
    where c.id = v_prior.customer_id and c.user_id = v_user_id;
    return query select v_prior.id, v_balance, false;
    return;
  end if;

  select * into v_customer
  from public.customers
  where id = p_customer_id and user_id = v_user_id
  for update;

  if not found then
    raise exception 'Customer not found';
  end if;

  select * into v_prior
  from public.ledger_transactions
  where user_id = v_user_id and idempotency_key = p_idempotency_key;

  if found then
    if v_prior.customer_id <> p_customer_id
      or v_prior.kind <> p_kind
      or v_prior.amount_cents <> p_amount_cents
      or v_prior.payment_method <> p_payment_method
      or coalesce(v_prior.note, '') <> coalesce(nullif(trim(p_note), ''), '') then
      raise exception 'Idempotency key was already used for a different transaction';
    end if;
    select c.balance_cents into v_balance
    from public.customers c
    where c.id = v_prior.customer_id and c.user_id = v_user_id;
    return query select v_prior.id, v_balance, false;
    return;
  end if;

  v_delta := case when p_kind = 'recharge' then p_amount_cents else -p_amount_cents end;
  v_balance := v_customer.balance_cents + v_delta;
  if v_balance < 0 then
    raise exception 'Insufficient member balance';
  end if;
  if not p_confirm_duplicate and exists (
    select 1
    from public.ledger_transactions t
    where t.user_id = v_user_id
      and t.customer_id = p_customer_id
      and t.kind = p_kind
      and t.amount_cents = p_amount_cents
      and t.created_at >= now() - interval '2 minutes'
  ) then
    raise exception 'Potential duplicate transaction; confirm explicitly';
  end if;

  perform set_config('app.member_ledger_write', 'on', true);
  insert into public.ledger_transactions (
    user_id, customer_id, kind, amount_cents, balance_delta_cents,
    balance_after_cents, payment_method, idempotency_key, note
  ) values (
    v_user_id, p_customer_id, p_kind, p_amount_cents, v_delta,
    v_balance, p_payment_method, p_idempotency_key, nullif(trim(p_note), '')
  )
  returning id into v_transaction_id;

  update public.customers
  set balance_cents = v_balance
  where id = p_customer_id and user_id = v_user_id;

  return query select v_transaction_id, v_balance, true;
end;
$$;

revoke all on function public.apply_member_transaction(uuid, text, bigint, text, uuid, text, boolean) from public;
grant execute on function public.apply_member_transaction(uuid, text, bigint, text, uuid, text, boolean) to authenticated;
