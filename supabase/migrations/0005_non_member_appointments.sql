alter table public.customers
  add column customer_type text not null default 'member'
  check (customer_type in ('member', 'non_member'));

alter table public.appointments add column guest_creation_key uuid;
create unique index appointments_guest_creation_key_idx
  on public.appointments (user_id, guest_creation_key)
  where guest_creation_key is not null;

create function public.create_non_member_appointment(
  p_request_id uuid,
  p_name text,
  p_starts_at timestamptz,
  p_ends_at timestamptz,
  p_services text[],
  p_special_request text,
  p_note text
)
returns table (customer jsonb, appointment jsonb)
language plpgsql
security invoker
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_customer public.customers%rowtype;
  v_appointment public.appointments%rowtype;
begin
  if v_user_id is null then raise exception 'Authentication required'; end if;
  if p_request_id is null then raise exception 'Request ID required'; end if;
  if p_name is null or length(trim(p_name)) not between 1 and 80 then
    raise exception 'Name must contain 1 to 80 characters';
  end if;
  if p_starts_at is null or p_ends_at is null or p_ends_at <= p_starts_at then
    raise exception 'Invalid appointment time';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_user_id::text || ':' || p_request_id::text, 0));
  select a.* into v_appointment from public.appointments a
    where a.user_id = v_user_id and a.guest_creation_key = p_request_id;
  if found then
    select c.* into v_customer from public.customers c
      where c.user_id = v_user_id and c.id = v_appointment.customer_id;
    if not found or v_customer.customer_type <> 'non_member'
      or v_appointment.customer_name is distinct from trim(p_name)
      or v_appointment.starts_at is distinct from p_starts_at
      or v_appointment.ends_at is distinct from p_ends_at
      or v_appointment.services is distinct from coalesce(p_services, '{}')
      or v_appointment.special_request is distinct from nullif(trim(p_special_request), '')
      or v_appointment.note is distinct from nullif(trim(p_note), '') then
      raise exception 'Request ID was already used for a different appointment';
    end if;
  else
    insert into public.customers (user_id, full_name, customer_type)
      values (v_user_id, trim(p_name), 'non_member') returning * into v_customer;
    insert into public.appointments
      (user_id, customer_id, customer_name, starts_at, ends_at, services, special_request, note, guest_creation_key)
      values (v_user_id, v_customer.id, trim(p_name), p_starts_at, p_ends_at, coalesce(p_services, '{}'),
        nullif(trim(p_special_request), ''), nullif(trim(p_note), ''), p_request_id)
      returning * into v_appointment;
  end if;
  return query select to_jsonb(v_customer), to_jsonb(v_appointment);
end;
$$;

revoke all on function public.create_non_member_appointment(uuid, text, timestamptz, timestamptz, text[], text, text) from public;
grant execute on function public.create_non_member_appointment(uuid, text, timestamptz, timestamptz, text[], text, text) to authenticated;
