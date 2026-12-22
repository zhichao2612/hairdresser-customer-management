create or replace function public.apply_member_transaction_with_discount(
  p_customer_id uuid,
  p_kind text,
  p_amount_cents bigint,
  p_payment_method text,
  p_idempotency_key uuid,
  p_note text default null,
  p_confirm_duplicate boolean default false,
  p_update_discount boolean default false,
  p_discount_percent smallint default null
)
returns table (transaction_id uuid, balance_cents bigint, applied boolean, discount_percent smallint)
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_user_id uuid := auth.uid();
  v_transaction record;
  v_discount_percent smallint;
begin
  if v_user_id is null then
    raise exception 'Authentication required';
  end if;
  if p_update_discount and p_discount_percent is not null
    and (p_discount_percent < 0 or p_discount_percent > 100) then
    raise exception 'Discount must be between zero and one hundred';
  end if;

  select * into v_transaction
  from public.apply_member_transaction(
    p_customer_id,
    p_kind,
    p_amount_cents,
    p_payment_method,
    p_idempotency_key,
    p_note,
    p_confirm_duplicate
  );

  if p_update_discount and v_transaction.applied then
    update public.customers
    set discount_percent = p_discount_percent
    where id = p_customer_id
      and user_id = v_user_id;
    if not found then
      raise exception 'Customer not found';
    end if;
  end if;

  select c.discount_percent into v_discount_percent
  from public.customers c
  where c.id = p_customer_id
    and c.user_id = v_user_id;

  return query select v_transaction.transaction_id, v_transaction.balance_cents, v_transaction.applied, v_discount_percent;
end;
$$;

revoke all on function public.apply_member_transaction_with_discount(uuid, text, bigint, text, uuid, text, boolean, boolean, smallint) from public;
grant execute on function public.apply_member_transaction_with_discount(uuid, text, bigint, text, uuid, text, boolean, boolean, smallint) to authenticated;
