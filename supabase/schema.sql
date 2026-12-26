-- Day by Day: run once in the SQL editor of a NEW Supabase project.
-- Contains no personal data. Row-level security limits every row to its owner.
begin;

create table public.settings (
  user_id uuid primary key default auth.uid() references auth.users(id) on delete cascade,
  timezone text not null default 'Asia/Dubai'
    check (timezone in ('Asia/Dubai', 'Asia/Kolkata')),
  morning_time time not null default '11:00',
  night_time time not null default '23:00'
);

create table public.recurring_tasks (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 180),
  active boolean not null default true,
  created_at timestamptz not null default now()
);
create index on public.recurring_tasks (user_id);

create table public.daily_tasks (
  id bigint generated always as identity primary key,
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  task_date date not null,
  title text not null check (char_length(btrim(title)) between 1 and 180),
  completed boolean not null default false,
  recurring_id bigint references public.recurring_tasks(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (user_id, task_date, recurring_id)
);

create table public.daily_notes (
  user_id uuid not null default auth.uid() references auth.users(id) on delete cascade,
  task_date date not null,
  note text not null default '',
  primary key (user_id, task_date)
);

do $$
declare t text;
begin
  foreach t in array array['settings','recurring_tasks','daily_tasks','daily_notes'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('create policy owner_only on public.%I for all to authenticated
      using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()))', t);
    execute format('revoke all on public.%I from anon, authenticated', t);
    execute format('grant select, insert, update, delete on public.%I to authenticated', t);
  end loop;
end $$;

-- Copy active recurring tasks into a day that has no tasks yet.
create function public.ensure_day(day date) returns void
language sql security invoker set search_path = '' as $$
  insert into public.daily_tasks (user_id, task_date, title, recurring_id)
  select r.user_id, day, r.title, r.id
  from public.recurring_tasks r
  where r.user_id = (select auth.uid()) and r.active
    and not exists (select 1 from public.daily_tasks d
                    where d.user_id = r.user_id and d.task_date = day)
  order by r.id
  on conflict do nothing;
$$;
revoke all on function public.ensure_day(date) from public, anon;
grant execute on function public.ensure_day(date) to authenticated;

commit;
