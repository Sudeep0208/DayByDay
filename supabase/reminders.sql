-- Push reminders. Run in the Supabase SQL editor after schema.sql and private/push_key.sql.
-- Safe to run again. Contains no secrets.
create extension if not exists pg_net with schema extensions;
create extension if not exists pg_cron;

begin;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
drop function if exists private.send_whatsapp(text);
drop function if exists private.send_email(uuid, text, text);

-- One row per phone or browser that turned notifications on.
create table if not exists public.push_subscriptions (
  endpoint text primary key check (endpoint like 'https://%'),
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  p256dh text not null,
  auth text not null,
  last_request_id bigint,
  created_at timestamptz not null default now()
);
alter table public.push_subscriptions enable row level security;
drop policy if exists owner_only on public.push_subscriptions;
create policy owner_only on public.push_subscriptions for all to authenticated
  using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));
revoke all on public.push_subscriptions from anon, authenticated;
grant select, insert, update, delete on public.push_subscriptions to authenticated;

-- Up to 10 reminder times a day. The first run copies the old morning and night times.
do $$ begin
  if not exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = 'settings' and column_name = 'reminder_times') then
    alter table public.settings add column reminder_times time[] not null default array['11:00', '23:00']::time[]
      check (cardinality(reminder_times) between 1 and 10 and array_position(reminder_times, null) is null);
    update public.settings set reminder_times = array[morning_time, night_time];
  end if;
end $$;

-- Remembers what was sent, so each reminder time goes out at most once a day.
create table if not exists private.sent_reminders (
  user_id uuid not null references auth.users(id) on delete cascade,
  local_date date not null,
  at time not null,
  sent_at timestamptz not null default now(),
  primary key (user_id, local_date, at)
);
alter table private.sent_reminders enable row level security;

create or replace function private.push_to_user(to_user uuid, title text, message text) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  s record;
  signing_key text;
  sent integer := 0;
begin
  select decrypted_secret into signing_key from vault.decrypted_secrets where name = 'vapid_private_key';
  if signing_key is null then
    raise exception 'vapid_private_key is missing: run private/push_key.sql first';
  end if;
  for s in select * from public.push_subscriptions where user_id = to_user loop
    update public.push_subscriptions set last_request_id = net.http_post(
      url := 'https://zvhvjqbotqggkatzmnpg.supabase.co/functions/v1/send-push',
      body := jsonb_build_object('key', signing_key, 'endpoint', s.endpoint, 'p256dh', s.p256dh,
        'auth', s.auth, 'title', title, 'body', message),
      timeout_milliseconds := 15000
    ) where endpoint = s.endpoint;
    sent := sent + 1;
  end loop;
  return sent;
end $$;

create or replace function private.send_due_reminders(at_time timestamptz default now()) returns integer
language plpgsql security definer set search_path = '' as $$
declare
  r record;
  total integer;
  done integer;
  sent integer := 0;
begin
  -- Forget phones whose push service says the subscription has ended.
  delete from public.push_subscriptions p using net._http_response h
    where h.id = p.last_request_id and h.status_code = 410;
  for r in
    select distinct s.user_id, k.at, d.day
    from public.settings s
    cross join lateral unnest(s.reminder_times) k(at)
    -- Yesterday is included so a reminder set just before midnight is not lost.
    cross join lateral (values ((at_time at time zone s.timezone)::date),
                               ((at_time at time zone s.timezone)::date - 1)) d(day)
    where at_time >= ((d.day + k.at) at time zone s.timezone)
      and at_time <  ((d.day + k.at) at time zone s.timezone) + interval '1 hour'
      and exists (select 1 from public.push_subscriptions p where p.user_id = s.user_id)
      and not exists (select 1 from private.sent_reminders l
                      where l.user_id = s.user_id and l.local_date = d.day and l.at = k.at)
  loop
    insert into private.sent_reminders (user_id, local_date, at, sent_at)
      values (r.user_id, r.day, r.at, at_time) on conflict do nothing;
    if found then
      select count(*), count(*) filter (where completed) into total, done
        from public.daily_tasks where user_id = r.user_id and task_date = r.day;
      -- Only counts are shown, so task names never appear on the lock screen.
      perform private.push_to_user(r.user_id,
        case when r.at < '12:00' then 'Plan your day' else 'Your checklist' end,
        case
          when r.at < '12:00' then 'Good morning! Add or check your tasks for today.'
          when total = 0 then 'Your checklist is empty today. Take a minute to fill it in.'
          when done = total then 'Well done! All ' || total || ' tasks are complete.'
          else done || ' of ' || total || ' tasks done today.'
        end);
      sent := sent + 1;
    end if;
  end loop;
  return sent;
end $$;

-- Used by the "Send a test" button; only reaches the signed-in user's own devices.
create or replace function public.send_test_push() returns integer
language sql security definer set search_path = '' as $$
  select private.push_to_user((select auth.uid()), 'Day by Day', 'Notifications are working.');
$$;
revoke all on function public.send_test_push() from public, anon;
grant execute on function public.send_test_push() to authenticated;
revoke all on all functions in schema private from public, anon, authenticated;
revoke all on all tables in schema private from public, anon, authenticated;

commit;

-- Checks every 5 minutes, using the times and time zone chosen in the app.
select cron.schedule('daybyday-reminders', '*/5 * * * *', 'select private.send_due_reminders()');
select cron.schedule('daybyday-cron-cleanup', '17 3 * * *',
  $$delete from cron.job_run_details where end_time < now() - interval '7 days'$$);
