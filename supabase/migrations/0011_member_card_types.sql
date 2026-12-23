alter table public.customers
  add column member_card_type text default 'other'
    check (member_card_type in (
      'discount_1500', 'discount_3000', 'discount_5000', 'discount_10000',
      'other', 'original_price', 'bonus_500', 'haircut_count'
    )),
  add column member_card_amount_cents bigint
    check (member_card_amount_cents is null or member_card_amount_cents > 0),
  add column haircut_count_total integer
    check (haircut_count_total is null or haircut_count_total > 0),
  add column haircut_count_remaining integer
    check (haircut_count_remaining is null or haircut_count_remaining >= 0);

update public.customers
set member_card_type = case discount_percent
      when 80 then 'discount_1500'
      when 70 then 'discount_3000'
      when 60 then 'discount_5000'
      when 50 then 'discount_10000'
      else 'other'
    end,
    member_card_amount_cents = case discount_percent
      when 80 then 150000
      when 70 then 300000
      when 60 then 500000
      when 50 then 1000000
      else null
    end;

alter table public.customers
  add constraint customers_haircut_count_card_check check (
    (member_card_type = 'haircut_count'
      and member_card_amount_cents is not null
      and haircut_count_total is not null
      and haircut_count_remaining is not null
      and haircut_count_remaining <= haircut_count_total)
    or (member_card_type <> 'haircut_count'
      and haircut_count_total is null
      and haircut_count_remaining is null)
  ),
  add constraint customers_bonus_card_amount_check check (
    member_card_type is distinct from 'bonus_500'
    or (member_card_amount_cents is not null and member_card_amount_cents = 50000)
  ),
  add constraint customers_fixed_card_amount_check check (
    (member_card_type is distinct from 'discount_1500'
      or (member_card_amount_cents is not null and member_card_amount_cents = 150000))
    and (member_card_type is distinct from 'discount_3000'
      or (member_card_amount_cents is not null and member_card_amount_cents = 300000))
    and (member_card_type is distinct from 'discount_5000'
      or (member_card_amount_cents is not null and member_card_amount_cents = 500000))
    and (member_card_type is distinct from 'discount_10000'
      or (member_card_amount_cents is not null and member_card_amount_cents = 1000000))
  );
