alter table public.customers
  add column if not exists follow_up_date date,
  add column if not exists follow_up_note text;

alter table public.service_records
  add column if not exists follow_up_completed_at timestamptz,
  add column if not exists follow_up_started_at timestamptz,
  add column if not exists follow_up_summary text,
  add column if not exists follow_up_request_id uuid;

create table if not exists public.service_follow_up_history (
  id uuid primary key,
  user_id uuid not null references auth.users(id) on delete cascade,
  service_record_id uuid not null references public.service_records(id) on delete restrict,
  due_at timestamptz not null,
  started_at timestamptz not null,
  completed_at timestamptz not null,
  summary text
);

alter table public.service_follow_up_history enable row level security;
drop policy if exists "service_follow_up_history_select_own" on public.service_follow_up_history;
create policy "service_follow_up_history_select_own" on public.service_follow_up_history
for select to authenticated using (user_id = (select auth.uid()));
revoke all on public.service_follow_up_history from public, anon, authenticated;
grant select on public.service_follow_up_history to authenticated;

create or replace function public.reset_service_follow_up_completion()
returns trigger
language plpgsql
set search_path = public, pg_temp
as $$
begin
  if new.follow_up_at is distinct from old.follow_up_at then
    new.follow_up_completed_at := null;
    new.follow_up_started_at := null;
    new.follow_up_summary := null;
    new.follow_up_request_id := null;
  end if;
  return new;
end;
$$;

drop trigger if exists service_records_reset_follow_up_completion on public.service_records;
create trigger service_records_reset_follow_up_completion
before update of follow_up_at on public.service_records
for each row execute function public.reset_service_follow_up_completion();

create or replace function public.complete_service_follow_up(
  p_service_record_id uuid,
  p_expected_follow_up_at timestamptz,
  p_started_at timestamptz,
  p_summary text,
  p_request_id uuid
)
returns setof public.service_records
language plpgsql
security definer
set search_path = public, pg_temp
as $$
declare
  v_record public.service_records%rowtype;
begin
  if auth.uid() is null then
    raise exception 'Authentication required';
  end if;
  if p_expected_follow_up_at is null or p_started_at is null or p_request_id is null then
    raise exception 'Follow-up date, start time and request id required';
  end if;
  if char_length(coalesce(p_summary, '')) > 2000 then
    raise exception 'Follow-up summary is too long';
  end if;

  select * into v_record
  from public.service_records
  where id = p_service_record_id and user_id = auth.uid()
  for update;
  if not found then
    raise exception 'Service record not found';
  end if;
  if v_record.follow_up_at is distinct from p_expected_follow_up_at then
    raise exception 'Follow-up date has changed';
  end if;

  if v_record.follow_up_completed_at is null then
    update public.service_records
    set follow_up_completed_at = now(),
        follow_up_started_at = p_started_at,
        follow_up_summary = coalesce(nullif(btrim(p_summary), ''), '无'),
        follow_up_request_id = p_request_id
    where id = v_record.id and user_id = auth.uid()
    returning * into v_record;
    insert into public.service_follow_up_history (id, user_id, service_record_id, due_at, started_at, completed_at, summary)
    values (p_request_id, v_record.user_id, v_record.id, v_record.follow_up_at, v_record.follow_up_started_at, v_record.follow_up_completed_at, v_record.follow_up_summary);
  elsif v_record.follow_up_request_id is distinct from p_request_id
    or v_record.follow_up_started_at is distinct from p_started_at
    or v_record.follow_up_summary is distinct from coalesce(nullif(btrim(p_summary), ''), '无') then
    raise exception 'Follow-up already completed; refresh to review';
  end if;
  return next v_record;
end;
$$;

revoke all on function public.complete_service_follow_up(uuid, timestamptz, timestamptz, text, uuid) from public, anon;
grant execute on function public.complete_service_follow_up(uuid, timestamptz, timestamptz, text, uuid) to authenticated;
