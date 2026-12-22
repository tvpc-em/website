-- ============================================================================
-- Migration 007: usage statistics for the website and the iPhone app
--
-- Counts visits, page views, and how often each member signs in. Shown to
-- Pastors / Admins only, on stats.html.
--
-- What is kept: daily totals per page, and for each member the sign-ins and
-- visits per day. What is NOT kept: which pages a particular member looked at,
-- and anything identifying visitors who are not signed in (no names, network
-- addresses, or cookies).
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. It is safe to run more than once.
--
-- Additive only: three new tables and two new functions. It does not change any
-- existing table, column, policy, or function, or the sign-in system.
-- Requires is_admin() from schema.sql.
-- ============================================================================

-- 1. TABLES (days are church time, Pacific)
-- ----------------------------------------------------------------------------
create table if not exists public.usage_daily (
  day date not null,
  platform text not null check (platform in ('web', 'ios')),
  page text not null,               -- '_visits' counts visits rather than a page
  total integer not null default 0,
  primary key (day, platform, page)
);

-- One row per sign-in, recognised by the id Supabase gives each signed-in session.
create table if not exists public.member_logins (
  session_id uuid primary key,
  member_id uuid not null references public.profiles(id) on delete cascade,
  platform text not null check (platform in ('web', 'ios')),
  signed_in_at timestamptz not null default now()
);
create index if not exists idx_member_logins_member on public.member_logins(member_id, signed_in_at);

create table if not exists public.member_visits (
  member_id uuid not null references public.profiles(id) on delete cascade,
  day date not null,
  platform text not null check (platform in ('web', 'ios')),
  total integer not null default 0,
  last_at timestamptz not null default now(),
  primary key (member_id, day, platform)
);

-- No policies: nobody can read or write these tables directly. The two functions
-- below are the only way in.
alter table public.usage_daily enable row level security;
alter table public.member_logins enable row level security;
alter table public.member_visits enable row level security;
revoke all on public.usage_daily, public.member_logins, public.member_visits from anon, authenticated;


-- 2. RECORDING
-- ----------------------------------------------------------------------------
-- p_page: the page or app screen that was opened (null = just record a sign-in).
-- p_new_visit: true for the first page after 30 minutes without activity.
create or replace function public.track_usage(
  p_platform text,
  p_page text default null,
  p_new_visit boolean default false
)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  v_day date := (now() at time zone 'America/Los_Angeles')::date;
  v_page text := lower(p_page);
  v_member uuid := auth.uid();
  v_session uuid;
  v_new_login boolean := false;
begin
  if p_platform is null or p_platform not in ('web', 'ios') then
    return;
  end if;

  if v_page is not null then
    -- Unknown or made-up names cannot fill the table: past 100 names they count as "other".
    if v_page !~ '^[a-z0-9][a-z0-9-]{0,39}$'
       or (not exists (select 1 from usage_daily where platform = p_platform and page = v_page)
           and (select count(distinct page) from usage_daily where platform = p_platform) >= 100) then
      v_page := 'other';
    end if;
    insert into usage_daily as u (day, platform, page, total) values (v_day, p_platform, v_page, 1)
    on conflict (day, platform, page) do update set total = u.total + 1;
  end if;

  if p_new_visit then
    insert into usage_daily as u (day, platform, page, total) values (v_day, p_platform, '_visits', 1)
    on conflict (day, platform, page) do update set total = u.total + 1;
  end if;

  if v_member is not null and exists (select 1 from profiles where id = v_member) then
    v_session := nullif(auth.jwt() ->> 'session_id', '')::uuid;
    if v_session is not null then
      insert into member_logins (session_id, member_id, platform)
      values (v_session, v_member, p_platform)
      on conflict (session_id) do nothing;
      v_new_login := found;
    end if;
    if p_new_visit or v_new_login then
      insert into member_visits as m (member_id, day, platform, total) values (v_member, v_day, p_platform, 1)
      on conflict (member_id, day, platform) do update set total = m.total + 1, last_at = now();
    end if;
  end if;
end;
$$;

revoke execute on function public.track_usage(text, text, boolean) from public;
grant execute on function public.track_usage(text, text, boolean) to anon, authenticated;


-- 3. REPORT (Pastors / Admins only)
-- ----------------------------------------------------------------------------
-- p_days: how many days back, counting today (null = everything).
create or replace function public.get_usage_stats(p_days integer default 30)
returns jsonb
language plpgsql
stable
security definer
set search_path = public
as $$
declare
  v_from date := case
    when p_days is null then date '2000-01-01'
    else (now() at time zone 'America/Los_Angeles')::date - (least(greatest(p_days, 1), 3660) - 1)
  end;
begin
  if not is_admin() then
    raise exception 'Only Pastors / Admins can see usage statistics.' using errcode = '42501';
  end if;

  return jsonb_build_object(
    'first_day', (select min(day) from usage_daily),
    'visits', (select coalesce(jsonb_object_agg(platform, n), '{}') from
      (select platform, sum(total) n from usage_daily where day >= v_from and page = '_visits' group by platform) t),
    'views', (select coalesce(jsonb_object_agg(platform, n), '{}') from
      (select platform, sum(total) n from usage_daily where day >= v_from and page <> '_visits' group by platform) t),
    'logins', (select coalesce(jsonb_object_agg(platform, n), '{}') from
      (select platform, count(*) n from member_logins
        where (signed_in_at at time zone 'America/Los_Angeles')::date >= v_from group by platform) t),
    'pages', (select coalesce(jsonb_agg(jsonb_build_object('platform', platform, 'page', page, 'views', n) order by n desc, page), '[]') from
      (select platform, page, sum(total) n from usage_daily where day >= v_from and page <> '_visits' group by platform, page) t),
    'members', (select coalesce(jsonb_agg(to_jsonb(t) order by t.logins desc, t.visits desc, t.name), '[]') from
      (select
         p.full_name as name,
         p.email,
         (select count(*) from member_logins l where l.member_id = p.id
           and (l.signed_in_at at time zone 'America/Los_Angeles')::date >= v_from) as logins,
         (select coalesce(sum(v.total), 0) from member_visits v where v.member_id = p.id and v.day >= v_from) as visits,
         (select coalesce(sum(v.total), 0) from member_visits v where v.member_id = p.id and v.day >= v_from and v.platform = 'web') as visits_web,
         (select coalesce(sum(v.total), 0) from member_visits v where v.member_id = p.id and v.day >= v_from and v.platform = 'ios') as visits_ios,
         (select max(v.last_at) from member_visits v where v.member_id = p.id) as last_visit
       from profiles p
       where p.status = 'approved') t)
  );
end;
$$;

revoke execute on function public.get_usage_stats(integer) from public, anon;
grant execute on function public.get_usage_stats(integer) to authenticated;

-- Make the new functions available to the website and app right away.
notify pgrst, 'reload schema';
