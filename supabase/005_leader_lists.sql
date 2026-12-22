-- ============================================================================
-- Migration 005: "Our Leaders" lists on the About Us page
--
-- Lets approved leaders and pastors / admins manage the lists of people under
-- "Our Leaders" on about.html (leaders.js): add, rename, reorder and delete
-- lists (Active Elder, Ordained Deacons, Praise Team, ...), and add, edit,
-- reorder and remove the people in them. Website only.
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. It is safe to run more than once: the lists that were on
-- the page before are added only when the tables are first created.
--
-- Additive only: two new tables and two new functions. It does not change any
-- existing table, column, policy, or function. Being on a list is display
-- only; it does not give anyone sign-in access or permissions.
-- Requires the helpers from schema.sql: is_leader_or_admin(), set_updated_at().
-- ============================================================================

-- 1. TABLES
-- ----------------------------------------------------------------------------
do $$
declare
  elders uuid;
  deacons uuid;
begin
  if to_regclass('public.leader_lists') is null then
    create table public.leader_lists (
      id uuid primary key default gen_random_uuid(),
      title text not null check (char_length(btrim(title)) between 1 and 80),
      sort_order integer not null default 0,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );

    create table public.leader_people (
      id uuid primary key default gen_random_uuid(),
      list_id uuid not null references public.leader_lists(id) on delete cascade,
      full_name text not null check (char_length(btrim(full_name)) between 1 and 100),
      role_label text not null default '' check (char_length(role_label) <= 60),
      email text not null default '' check (char_length(email) <= 200),
      sort_order integer not null default 0,
      created_at timestamptz not null default now(),
      updated_at timestamptz not null default now()
    );
    create index idx_leader_people_list on public.leader_people(list_id, sort_order);

    insert into public.leader_lists (title, sort_order) values ('Active Elder', 1) returning id into elders;
    insert into public.leader_lists (title, sort_order) values ('Ordained Deacons', 2) returning id into deacons;
    insert into public.leader_people (list_id, full_name, email, sort_order) values
      (elders,  'Jay Cho',       'tvpcem@gmail.com', 1),
      (deacons, 'Stephanie Lee', 'tvpcem@gmail.com', 1),
      (deacons, 'Toni Cheng',    'tvpcem@gmail.com', 2);
  end if;
end
$$;

drop trigger if exists trg_leader_lists_updated_at on public.leader_lists;
create trigger trg_leader_lists_updated_at
  before update on public.leader_lists
  for each row execute function public.set_updated_at();

drop trigger if exists trg_leader_people_updated_at on public.leader_people;
create trigger trg_leader_people_updated_at
  before update on public.leader_people
  for each row execute function public.set_updated_at();


-- 2. WHO CAN DO WHAT
-- ----------------------------------------------------------------------------
-- The lists are on a public page, so everyone can read them. Only approved
-- leaders and pastors / admins can change them.
alter table public.leader_lists enable row level security;
alter table public.leader_people enable row level security;

drop policy if exists "Anyone can read leader lists" on public.leader_lists;
create policy "Anyone can read leader lists"
  on public.leader_lists for select
  using (true);

drop policy if exists "Leaders and admins manage leader lists" on public.leader_lists;
create policy "Leaders and admins manage leader lists"
  on public.leader_lists for all
  using (public.is_leader_or_admin())
  with check (public.is_leader_or_admin());

drop policy if exists "Anyone can read leader people" on public.leader_people;
create policy "Anyone can read leader people"
  on public.leader_people for select
  using (true);

drop policy if exists "Leaders and admins manage leader people" on public.leader_people;
create policy "Leaders and admins manage leader people"
  on public.leader_people for all
  using (public.is_leader_or_admin())
  with check (public.is_leader_or_admin());

grant select on public.leader_lists, public.leader_people to anon, authenticated;
grant insert, update, delete on public.leader_lists, public.leader_people to authenticated;


-- 3. MOVE UP / DOWN
-- ----------------------------------------------------------------------------
-- Saves a whole new order in one step. These run with the caller's own rights
-- (security invoker), so the policies above still decide who may reorder.
-- Each returns how many rows were changed: 0 means "not allowed".
create or replace function public.reorder_leader_lists(ordered_ids uuid[])
returns integer
language sql
security invoker
set search_path = public
as $$
  with changed as (
    update public.leader_lists t
       set sort_order = o.position::integer
      from unnest(ordered_ids) with ordinality as o(id, position)
     where t.id = o.id
    returning 1
  )
  select count(*)::integer from changed;
$$;

create or replace function public.reorder_leader_people(ordered_ids uuid[])
returns integer
language sql
security invoker
set search_path = public
as $$
  with changed as (
    update public.leader_people t
       set sort_order = o.position::integer
      from unnest(ordered_ids) with ordinality as o(id, position)
     where t.id = o.id
    returning 1
  )
  select count(*)::integer from changed;
$$;

revoke execute on function public.reorder_leader_lists(uuid[]) from public, anon;
revoke execute on function public.reorder_leader_people(uuid[]) from public, anon;
grant execute on function public.reorder_leader_lists(uuid[]) to authenticated;
grant execute on function public.reorder_leader_people(uuid[]) to authenticated;

-- Make the new tables visible to the website right away.
notify pgrst, 'reload schema';
