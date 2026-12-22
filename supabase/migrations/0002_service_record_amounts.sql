alter table public.service_records
  add column haircut_amount_cents bigint not null default 0 check (haircut_amount_cents >= 0),
  add column perm_amount_cents bigint not null default 0 check (perm_amount_cents >= 0),
  add column color_amount_cents bigint not null default 0 check (color_amount_cents >= 0),
  add column care_amount_cents bigint not null default 0 check (care_amount_cents >= 0),
  add column other_amount_cents bigint not null default 0 check (other_amount_cents >= 0),
  add column follow_up_at timestamptz,
  add column next_perm_at timestamptz,
  add column next_color_at timestamptz;

create or replace function public.update_customer_last_visit_from_service_record()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  update public.customers
  set last_visit_at = greatest(coalesce(last_visit_at, new.service_date), new.service_date)
  where id = new.customer_id
    and user_id = new.user_id;
  return new;
end;
$$;

create trigger service_records_update_customer_last_visit
after insert on public.service_records
for each row execute function public.update_customer_last_visit_from_service_record();
