alter table public.ledger_transactions
  drop constraint if exists ledger_transactions_kind_check;
alter table public.ledger_transactions
  add constraint ledger_transactions_kind_check
  check (kind in ('recharge', 'charge', 'refund', 'reversal', 'opening_balance'));

create or replace function public.create_member_with_opening_balance(
  p_customer jsonb,
  p_opening_balance_cents bigint,
  p_request_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_input public.customers%rowtype;
  v_customer public.customers%rowtype;
  v_prior public.ledger_transactions%rowtype;
  v_previous_guard text := current_setting('app.member_ledger_write', true);
begin
  if v_user_id is null then raise exception 'Authentication required'; end if;
  if p_request_id is null then raise exception 'Request ID required'; end if;
  if p_opening_balance_cents is null or p_opening_balance_cents <= 0
    or p_opening_balance_cents > 9007199254740991 then
    raise exception 'Invalid opening balance';
  end if;
  if p_customer is null or jsonb_typeof(p_customer) <> 'object'
    or p_customer - array['full_name', 'wechat_name', 'wechat_note', 'phone', 'discount_percent',
      'notes', 'preference', 'important_note', 'follow_up_date', 'follow_up_note',
      'member_card_type', 'member_card_amount_cents', 'member_card_opened_date',
      'haircut_count_total', 'haircut_count_remaining'] <> '{}'::jsonb then
    raise exception 'Invalid customer fields';
  end if;

  perform pg_advisory_xact_lock(hashtextextended(v_user_id::text || ':' || p_request_id::text, 0));
  select * into v_prior from public.ledger_transactions
    where user_id = v_user_id and idempotency_key = p_request_id;
  if found then
    select * into v_customer from public.customers
      where id = v_prior.customer_id and user_id = v_user_id;
    if not found or v_prior.kind <> 'opening_balance'
      or v_prior.amount_cents <> p_opening_balance_cents
      or not (p_customer <@ to_jsonb(v_customer)) then
      raise exception 'Request was already used or customer has changed; verify customer list';
    end if;
    return to_jsonb(v_customer);
  end if;

  v_input := jsonb_populate_record(null::public.customers, p_customer);
  insert into public.customers (
    user_id, full_name, wechat_name, wechat_note, phone, discount_percent, notes,
    preference, important_note, follow_up_date, follow_up_note, member_card_type,
    member_card_amount_cents, member_card_opened_date, haircut_count_total, haircut_count_remaining
  ) values (
    v_user_id, v_input.full_name, v_input.wechat_name, v_input.wechat_note, v_input.phone,
    v_input.discount_percent, v_input.notes, v_input.preference, v_input.important_note,
    v_input.follow_up_date, v_input.follow_up_note, v_input.member_card_type,
    v_input.member_card_amount_cents, v_input.member_card_opened_date,
    v_input.haircut_count_total, v_input.haircut_count_remaining
  ) returning * into v_customer;
  insert into public.ledger_transactions (
    user_id, customer_id, kind, amount_cents, balance_delta_cents, balance_after_cents,
    payment_method, idempotency_key, note
  ) values (
    v_user_id, v_customer.id, 'opening_balance', p_opening_balance_cents, p_opening_balance_cents,
    p_opening_balance_cents, 'manual', p_request_id, '老会员转入余额'
  );
  perform set_config('app.member_ledger_write', 'on', true);
  update public.customers set balance_cents = p_opening_balance_cents
    where id = v_customer.id and user_id = v_user_id returning * into v_customer;
  perform set_config('app.member_ledger_write', coalesce(v_previous_guard, 'off'), true);
  return to_jsonb(v_customer);
end;
$$;

revoke all on function public.create_member_with_opening_balance(jsonb, bigint, uuid) from public;
grant execute on function public.create_member_with_opening_balance(jsonb, bigint, uuid) to authenticated;
