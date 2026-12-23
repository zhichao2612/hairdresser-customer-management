-- Run only against an isolated fictional_opening_test database with migrations through 0013.
do $$
begin
  if current_database() <> 'fictional_opening_test' or exists (select 1 from auth.users) then
    raise exception 'An empty fictional_opening_test database is required';
  end if;
  if has_function_privilege('anon', 'public.create_member_with_opening_balance(jsonb,bigint,uuid)', 'execute')
    or not has_function_privilege('authenticated', 'public.create_member_with_opening_balance(jsonb,bigint,uuid)', 'execute') then
    raise exception 'Incorrect opening balance function permissions';
  end if;
end $$;
begin;
insert into auth.users (id) values
  ('00000000-0000-0000-0000-000000000001'),
  ('00000000-0000-0000-0000-000000000002');
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
set local role authenticated;
do $$
declare
  input jsonb := '{"full_name":"虚构会员","member_card_type":"discount_1500","member_card_amount_cents":150000,"discount_percent":80,"member_card_opened_date":"2020-02-29"}';
  first_customer jsonb;
  retry_customer jsonb;
  v_customer_id uuid;
  rejected boolean := false;
begin
  first_customer := public.create_member_with_opening_balance(input, 12345, '10000000-0000-0000-0000-000000000001');
  retry_customer := public.create_member_with_opening_balance(input, 12345, '10000000-0000-0000-0000-000000000001');
  v_customer_id := (first_customer->>'id')::uuid;
  if first_customer <> retry_customer or (first_customer->>'balance_cents')::bigint <> 12345
    or (select count(*) from public.customers) <> 1
    or (select count(*) from public.ledger_transactions where kind = 'opening_balance' and balance_delta_cents = 12345) <> 1
    or (select count(*) from public.ledger_transactions where kind = 'recharge') <> 0 then
    raise exception 'Opening balance was not recorded exactly once';
  end if;
  begin
    perform public.create_member_with_opening_balance(input, 23456, '10000000-0000-0000-0000-000000000001');
  exception when others then rejected := true;
  end;
  if not rejected then raise exception 'Conflicting retry was not rejected'; end if;
  rejected := false;
  begin
    perform public.create_member_with_opening_balance(input || '{"balance_cents":999}'::jsonb, 100, '10000000-0000-0000-0000-000000000002');
  exception when others then rejected := true;
  end;
  if not rejected or (select count(*) from public.customers) <> 1 then
    raise exception 'Invalid input was not rolled back';
  end if;
  rejected := false;
  begin
    update public.customers set balance_cents = 999 where id = v_customer_id;
  exception when others then rejected := true;
  end;
  if not rejected then raise exception 'Direct balance update was allowed'; end if;
  perform public.apply_member_transaction(v_customer_id, 'charge', 345, 'member_balance', '20000000-0000-0000-0000-000000000001');
  if (select balance_cents from public.customers where id = v_customer_id) <> 12000
    or (select sum(balance_delta_cents) from public.ledger_transactions where customer_id = v_customer_id) <> 12000
    or public.export_text_backup() #>> '{tables,ledger_transactions,0,kind}' is null then
    raise exception 'Subsequent charge or backup failed';
  end if;
end $$;
create temporary table opening_backup as select public.export_text_backup() as value;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000002', true);
do $$
begin
  if exists (select 1 from public.customers) or exists (select 1 from public.ledger_transactions) then
    raise exception 'Another account can see transferred balances';
  end if;
end $$;
reset role;
delete from public.ledger_transactions;
delete from public.customers;
select set_config('request.jwt.claim.sub', '00000000-0000-0000-0000-000000000001', true);
set local role authenticated;
select public.restore_text_backup(value, auth.uid()) from opening_backup;
do $$
begin
  if (select count(*) from public.ledger_transactions where kind = 'opening_balance') <> 1
    or (select balance_cents from public.customers) <> 12000
    or (select sum(balance_delta_cents) from public.ledger_transactions) <> 12000 then
    raise exception 'Opening balance did not survive backup restore';
  end if;
end $$;
rollback;
