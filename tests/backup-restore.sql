-- Run only against an empty, isolated fictional_backup_test database.
do $$
begin
  if current_database() <> 'fictional_backup_test' or exists (select 1 from auth.users) then
    raise exception 'An empty fictional_backup_test database is required';
  end if;
  if has_function_privilege('anon', 'public.restore_text_backup(jsonb,uuid)', 'execute')
    or not has_function_privilege('authenticated', 'public.restore_text_backup(jsonb,uuid)', 'execute') then
    raise exception 'Restore function has incorrect permissions';
  end if;
end $$;
begin;
insert into auth.users (id) values
  ('00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000002');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
set local role authenticated;
insert into public.customers (id, full_name) values ('10000000-0000-0000-0000-000000000001', '虚构顾客');
select * from public.apply_member_transaction('10000000-0000-0000-0000-000000000001', 'recharge', 900, 'cash', '20000000-0000-0000-0000-000000000001');
insert into public.service_records (id, customer_id, services, follow_up_at)
values ('30000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', array['剪发'], '2026-01-01');
select public.complete_service_follow_up('30000000-0000-0000-0000-000000000001', '2026-01-01', '2026-01-02', '虚构总结', '40000000-0000-0000-0000-000000000001');
insert into public.appointments (id, customer_id, customer_name, starts_at, ends_at, status)
values ('50000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', '虚构顾客', '2026-01-01', '2026-01-02', 'cancelled');
insert into public.follow_up_tasks (id, customer_id, task_type, due_at)
values ('60000000-0000-0000-0000-000000000001', '10000000-0000-0000-0000-000000000001', 'aftercare', '2026-02-01');
create temporary table fictional_snapshot as select public.export_text_backup() as value;

-- A nonempty account must not be modified.
do $$
begin
  begin
    perform public.restore_text_backup((select value from fictional_snapshot), auth.uid());
    raise exception 'Expected nonempty account rejection';
  exception when others then
    if sqlerrm not like '%empty account%' then raise; end if;
  end;
  if (public.export_text_backup()->'tables') is distinct from (select value->'tables' from fictional_snapshot) then
    raise exception 'Rejected restore modified existing data';
  end if;
end $$;

-- UUID collisions in another account must also fail atomically.
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000002', true);
do $$
begin
  begin
    perform public.restore_text_backup((select value from fictional_snapshot), auth.uid());
    raise exception 'Expected identifier collision';
  exception when unique_violation then null;
  end;
  if jsonb_array_length(public.export_text_backup() #> '{tables,customers}') <> 0 then
    raise exception 'Failed restore left partial data';
  end if;
end $$;

-- A follow-up cannot reference a service that belongs to the source account.
do $$
declare b jsonb := (select value from fictional_snapshot);
begin
  b := jsonb_set(b, '{tables,customers,0,id}', '"10000000-0000-0000-0000-000000000091"');
  b := jsonb_set(b, '{tables,ledger_transactions,0,id}', '"20000000-0000-0000-0000-000000000091"');
  b := jsonb_set(b, '{tables,ledger_transactions,0,customer_id}', '"10000000-0000-0000-0000-000000000091"');
  b := jsonb_set(b, '{tables,service_records,0,id}', '"30000000-0000-0000-0000-000000000091"');
  b := jsonb_set(b, '{tables,service_records,0,customer_id}', '"10000000-0000-0000-0000-000000000091"');
  b := jsonb_set(b, '{tables,appointments,0,id}', '"50000000-0000-0000-0000-000000000091"');
  b := jsonb_set(b, '{tables,appointments,0,customer_id}', '"10000000-0000-0000-0000-000000000091"');
  b := jsonb_set(b, '{tables,follow_up_tasks,0,id}', '"60000000-0000-0000-0000-000000000091"');
  b := jsonb_set(b, '{tables,follow_up_tasks,0,customer_id}', '"10000000-0000-0000-0000-000000000091"');
  begin
    perform public.restore_text_backup(b, auth.uid());
    raise exception 'Expected cross-account follow-up rejection';
  exception when others then
    if sqlerrm not like '%follow-up history%' then raise; end if;
  end;
  if jsonb_array_length(public.export_text_backup() #> '{tables,customers}') <> 0 then
    raise exception 'Cross-account restore left partial data';
  end if;
end $$;

-- Delete only the isolated fictional source, so preserved UUIDs can be restored.
reset role;
delete from public.service_follow_up_history;
delete from public.follow_up_tasks;
delete from public.appointments;
delete from public.ledger_transactions;
delete from public.service_records;
delete from public.customers;
set local role authenticated;
do $$
declare b jsonb := (select value from fictional_snapshot);
begin
  begin
    perform public.restore_text_backup(jsonb_set(b, '{tables,customers,0,user_id}', '"other"'), auth.uid());
    raise exception 'Expected owner rejection';
  exception when others then
    if sqlerrm not like '%ownership%' then raise; end if;
  end;
  begin
    perform public.restore_text_backup(jsonb_set(b, '{tables,customers,0,balance_cents}', '"901"'), auth.uid());
    raise exception 'Expected balance rejection';
  exception when others then
    if sqlerrm not like '%balance does not match%' then raise; end if;
  end;
  begin
    perform public.restore_text_backup(jsonb_set(b, '{tables,service_follow_up_history,0,service_record_id}', '"00000000-0000-0000-0000-000000000099"'), auth.uid());
    raise exception 'Expected invalid follow-up rejection';
  exception when others then
    if sqlerrm not like '%follow-up history%' then raise; end if;
  end;
  if jsonb_array_length(public.export_text_backup() #> '{tables,customers}') <> 0 then
    raise exception 'Rejected backup left partial data';
  end if;
  begin
    perform public.restore_text_backup(b, '00000000-0000-0000-0000-000000000001');
    raise exception 'Expected account-change rejection';
  exception when others then
    if sqlerrm not like '%Target account changed%' then raise; end if;
  end;
end $$;
select public.restore_text_backup(value, auth.uid()) from fictional_snapshot;
do $$
declare
  b jsonb := (select value from fictional_snapshot);
  restored jsonb := public.export_text_backup();
  n text;
  expected jsonb;
  actual jsonb;
begin
  foreach n in array array['customers', 'ledger_transactions', 'service_records', 'appointments', 'follow_up_tasks', 'service_follow_up_history'] loop
    select coalesce(jsonb_agg(r - 'user_id' order by r->>'id'), '[]'::jsonb) into expected from jsonb_array_elements(b->'tables'->n) r;
    select coalesce(jsonb_agg(r - 'user_id' order by r->>'id'), '[]'::jsonb) into actual from jsonb_array_elements(restored->'tables'->n) r;
    if expected is distinct from actual then raise exception 'Restored % differs', n; end if;
  end loop;
  if exists (select 1 from public.customers where user_id <> auth.uid()) then
    raise exception 'Restored data has incorrect ownership';
  end if;
end $$;
rollback;
