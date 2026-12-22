create or replace function public.restore_text_backup(p_backup jsonb, p_expected_user_id uuid)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_source_id text;
  v_tables jsonb;
  v_name text;
  v_previous_guard text := current_setting('app.member_ledger_write', true);
begin
  if v_user_id is null then raise exception 'Authentication required'; end if;
  if v_user_id is distinct from p_expected_user_id then raise exception 'Target account changed'; end if;
  if jsonb_typeof(p_backup) is distinct from 'object' or p_backup->>'version' is distinct from '1'
    or jsonb_typeof(p_backup->'tables') is distinct from 'object'
    or nullif(p_backup->>'user_id', '') is null then
    raise exception 'Invalid backup format';
  end if;
  v_source_id := p_backup->>'user_id';
  v_tables := p_backup->'tables';
  foreach v_name in array array['customers', 'ledger_transactions', 'service_records', 'appointments', 'follow_up_tasks', 'service_follow_up_history'] loop
    if jsonb_typeof(v_tables->v_name) is distinct from 'array' then
      raise exception 'Backup table % is missing', v_name;
    end if;
    if exists (
      select 1 from jsonb_array_elements(v_tables->v_name) r
      where jsonb_typeof(r) is distinct from 'object'
        or r->>'user_id' is distinct from v_source_id
        or nullif(r->>'id', '') is null
    ) then
      raise exception 'Backup table % has invalid ownership or identifiers', v_name;
    end if;
  end loop;
  if jsonb_array_length(v_tables->'customers') + jsonb_array_length(v_tables->'ledger_transactions')
    + jsonb_array_length(v_tables->'service_records') + jsonb_array_length(v_tables->'appointments')
    + jsonb_array_length(v_tables->'follow_up_tasks') + jsonb_array_length(v_tables->'service_follow_up_history') = 0 then
    raise exception 'Empty backup has no data to restore';
  end if;

  lock table public.customers, public.ledger_transactions, public.service_records,
    public.appointments, public.follow_up_tasks, public.service_follow_up_history in share row exclusive mode;
  if exists (select 1 from public.customers where user_id = v_user_id)
    or exists (select 1 from public.ledger_transactions where user_id = v_user_id)
    or exists (select 1 from public.service_records where user_id = v_user_id)
    or exists (select 1 from public.appointments where user_id = v_user_id)
    or exists (select 1 from public.follow_up_tasks where user_id = v_user_id)
    or exists (select 1 from public.service_follow_up_history where user_id = v_user_id) then
    raise exception 'Restore requires an empty account';
  end if;

  perform set_config('app.member_ledger_write', 'on', true);
  insert into public.customers
    select (jsonb_populate_record(null::public.customers, r || jsonb_build_object('user_id', v_user_id))).*
    from jsonb_array_elements(v_tables->'customers') r;
  insert into public.ledger_transactions
    select (jsonb_populate_record(null::public.ledger_transactions, r || jsonb_build_object('user_id', v_user_id))).*
    from jsonb_array_elements(v_tables->'ledger_transactions') r;
  if exists (
    select 1 from public.customers c
    where c.user_id = v_user_id and c.balance_cents is distinct from (
      select coalesce(sum(l.balance_delta_cents), 0)
      from public.ledger_transactions l where l.user_id = v_user_id and l.customer_id = c.id
    )
  ) then
    raise exception 'Backup balance does not match ledger';
  end if;
  insert into public.service_records
    select (jsonb_populate_record(null::public.service_records, r || jsonb_build_object('user_id', v_user_id))).*
    from jsonb_array_elements(v_tables->'service_records') r;
  update public.customers c
    set last_visit_at = (r->>'last_visit_at')::timestamptz
    from jsonb_array_elements(v_tables->'customers') r
    where c.user_id = v_user_id and c.id = (r->>'id')::uuid
      and c.last_visit_at is distinct from (r->>'last_visit_at')::timestamptz;
  insert into public.appointments
    select (jsonb_populate_record(null::public.appointments, r || jsonb_build_object('user_id', v_user_id))).*
    from jsonb_array_elements(v_tables->'appointments') r;
  insert into public.follow_up_tasks
    select (jsonb_populate_record(null::public.follow_up_tasks, r || jsonb_build_object('user_id', v_user_id))).*
    from jsonb_array_elements(v_tables->'follow_up_tasks') r;
  if exists (
    select 1 from jsonb_array_elements(v_tables->'service_follow_up_history') r
    where not exists (
      select 1 from public.service_records s
      where s.user_id = v_user_id and s.id = (r->>'service_record_id')::uuid
    )
  ) then
    raise exception 'Backup follow-up history references another account or missing service';
  end if;
  insert into public.service_follow_up_history
    select (jsonb_populate_record(null::public.service_follow_up_history, r || jsonb_build_object('user_id', v_user_id))).*
    from jsonb_array_elements(v_tables->'service_follow_up_history') r;
  perform set_config('app.member_ledger_write', coalesce(v_previous_guard, 'off'), true);

  return jsonb_build_object(
    'restored', true,
    'counts', jsonb_build_object(
      'customers', jsonb_array_length(v_tables->'customers'),
      'ledger_transactions', jsonb_array_length(v_tables->'ledger_transactions'),
      'service_records', jsonb_array_length(v_tables->'service_records'),
      'appointments', jsonb_array_length(v_tables->'appointments'),
      'follow_up_tasks', jsonb_array_length(v_tables->'follow_up_tasks'),
      'service_follow_up_history', jsonb_array_length(v_tables->'service_follow_up_history')
    )
  );
end;
$$;

revoke all on function public.restore_text_backup(jsonb, uuid) from public, anon;
grant execute on function public.restore_text_backup(jsonb, uuid) to authenticated;
