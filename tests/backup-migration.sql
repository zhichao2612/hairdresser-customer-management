-- Run only against an isolated test database with 0001-0005 and 0008-0009 applied.
do $$
begin
  if current_database() <> 'fictional_backup_test' or exists (select 1 from auth.users) then
    raise exception 'An empty fictional_backup_test database is required';
  end if;
  if has_function_privilege('anon', 'public.export_text_backup()', 'execute')
    or not has_function_privilege('authenticated', 'public.export_text_backup()', 'execute') then
    raise exception 'Backup function has incorrect permissions';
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
do $$
declare b jsonb;
begin
  select value into b from fictional_snapshot;
  if jsonb_array_length(b #> '{tables,customers}') <> 1
    or jsonb_array_length(b #> '{tables,ledger_transactions}') <> 1
    or jsonb_array_length(b #> '{tables,service_records}') <> 1
    or jsonb_array_length(b #> '{tables,service_follow_up_history}') <> 1
    or jsonb_array_length(b #> '{tables,appointments}') <> 1
    or jsonb_array_length(b #> '{tables,follow_up_tasks}') <> 1
    or b #>> '{tables,customers,0,balance_cents}' <> '900'
    or b #>> '{tables,ledger_transactions,0,balance_delta_cents}' <> '900'
    or b #>> '{tables,service_follow_up_history,0,summary}' <> '虚构总结' then
    raise exception 'Snapshot is incomplete';
  end if;
end $$;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000002', true);
do $$
begin
  if jsonb_array_length(public.export_text_backup() #> '{tables,customers}') <> 0 then
    raise exception 'Snapshot leaked another account';
  end if;
end $$;
reset role;

-- This destructive round trip is confined to this transaction in an isolated test database.
alter table public.customers disable trigger user;
alter table public.service_records disable trigger user;
delete from public.service_follow_up_history;
delete from public.follow_up_tasks;
delete from public.appointments;
delete from public.ledger_transactions;
delete from public.service_records;
delete from public.customers;
insert into public.customers select (jsonb_populate_recordset(null::public.customers, value #> '{tables,customers}')).* from fictional_snapshot;
insert into public.ledger_transactions select (jsonb_populate_recordset(null::public.ledger_transactions, value #> '{tables,ledger_transactions}')).* from fictional_snapshot;
insert into public.service_records select (jsonb_populate_recordset(null::public.service_records, value #> '{tables,service_records}')).* from fictional_snapshot;
insert into public.appointments select (jsonb_populate_recordset(null::public.appointments, value #> '{tables,appointments}')).* from fictional_snapshot;
insert into public.follow_up_tasks select (jsonb_populate_recordset(null::public.follow_up_tasks, value #> '{tables,follow_up_tasks}')).* from fictional_snapshot;
insert into public.service_follow_up_history select (jsonb_populate_recordset(null::public.service_follow_up_history, value #> '{tables,service_follow_up_history}')).* from fictional_snapshot;
alter table public.customers enable trigger user;
alter table public.service_records enable trigger user;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
set local role authenticated;
do $$
begin
  if (select value -> 'tables' from fictional_snapshot) is distinct from (public.export_text_backup() -> 'tables') then
    raise exception 'Restored rows differ from snapshot';
  end if;
end $$;
rollback;
