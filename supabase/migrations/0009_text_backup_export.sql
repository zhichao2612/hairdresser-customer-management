create or replace function public.export_text_backup()
returns jsonb
language sql
stable
security invoker
set search_path = public, pg_temp
as $$
  select jsonb_build_object(
    'version', 1,
    'user_id', auth.uid(),
    'exported_at', statement_timestamp(),
    'tables', jsonb_build_object(
      'customers', coalesce((
        select jsonb_agg(to_jsonb(c) || jsonb_build_object('balance_cents', c.balance_cents::text) order by c.id)
        from public.customers c where c.user_id = auth.uid()
      ), '[]'::jsonb),
      'ledger_transactions', coalesce((
        select jsonb_agg(to_jsonb(l) || jsonb_build_object(
          'amount_cents', l.amount_cents::text,
          'balance_delta_cents', l.balance_delta_cents::text,
          'balance_after_cents', l.balance_after_cents::text
        ) order by l.id)
        from public.ledger_transactions l where l.user_id = auth.uid()
      ), '[]'::jsonb),
      'service_records', coalesce((
        select jsonb_agg(to_jsonb(s) || jsonb_build_object(
          'haircut_amount_cents', s.haircut_amount_cents::text,
          'perm_amount_cents', s.perm_amount_cents::text,
          'color_amount_cents', s.color_amount_cents::text,
          'care_amount_cents', s.care_amount_cents::text,
          'other_amount_cents', s.other_amount_cents::text
        ) order by s.id)
        from public.service_records s where s.user_id = auth.uid()
      ), '[]'::jsonb),
      'appointments', coalesce((
        select jsonb_agg(to_jsonb(a) order by a.id)
        from public.appointments a where a.user_id = auth.uid()
      ), '[]'::jsonb),
      'follow_up_tasks', coalesce((
        select jsonb_agg(to_jsonb(t) order by t.id)
        from public.follow_up_tasks t where t.user_id = auth.uid()
      ), '[]'::jsonb),
      'service_follow_up_history', coalesce((
        select jsonb_agg(to_jsonb(h) order by h.id)
        from public.service_follow_up_history h where h.user_id = auth.uid()
      ), '[]'::jsonb)
    )
  )
  where auth.uid() is not null;
$$;

revoke all on function public.export_text_backup() from public, anon;
grant execute on function public.export_text_backup() to authenticated;
