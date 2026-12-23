-- ============================================================================
-- Migration 010: bulletin board for each Sunday
--
-- A list of things the church wants to announce during the service, in order.
-- An item can stay up for one Sunday or several. Shown to approved members in
-- the iPhone app; leaders and Pastors edit it there or on sunday.html.
--
-- Also lets a Sunday's files (migration 008) belong to the announcements as well
-- as the sermon.
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Run 008_sunday_plans.sql first. Safe to run more than once.
--
-- Additive only: one new table, one new function, and one new column with a
-- default on sunday_files. Existing files stay with the sermon.
-- ============================================================================

create table if not exists public.bulletin_items (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 200),
  details text not null default '' check (char_length(details) <= 3000),
  link text not null default '' check (link = '' or (link ~ '^https://[^[:space:]]+$' and char_length(link) <= 2000)),
  -- Shown on every Sunday from the first to the last. The same day twice means one Sunday.
  first_sunday date not null check (extract(isodow from first_sunday) = 7),
  last_sunday date not null check (extract(isodow from last_sunday) = 7),
  sort_order integer not null default 0,
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint bulletin_items_days_in_order check (last_sunday >= first_sunday)
);
create index if not exists idx_bulletin_items_days on public.bulletin_items(last_sunday, first_sunday);

drop trigger if exists trg_bulletin_items_updated_at on public.bulletin_items;
create trigger trg_bulletin_items_updated_at
  before update on public.bulletin_items
  for each row execute function public.set_updated_at();

alter table public.bulletin_items enable row level security;

drop policy if exists "Approved members read bulletin items" on public.bulletin_items;
create policy "Approved members read bulletin items"
  on public.bulletin_items for select to authenticated
  using (public.is_approved());

drop policy if exists "Leaders and admins manage bulletin items" on public.bulletin_items;
create policy "Leaders and admins manage bulletin items"
  on public.bulletin_items for all to authenticated
  using (public.is_leader_or_admin())
  with check (public.is_leader_or_admin());

revoke all on public.bulletin_items from anon;
grant select, insert, update, delete on public.bulletin_items to authenticated;

-- Saves a new order in one step, with the caller's own rights. Returns how many rows
-- were changed: 0 means "not allowed".
create or replace function public.reorder_bulletin_items(ordered_ids uuid[])
returns integer
language sql
security invoker
set search_path = public
as $$
  with changed as (
    update public.bulletin_items t
       set sort_order = o.position::integer
      from unnest(ordered_ids) with ordinality as o(id, position)
     where t.id = o.id
    returning 1
  )
  select count(*)::integer from changed;
$$;
revoke execute on function public.reorder_bulletin_items(uuid[]) from public, anon;
grant execute on function public.reorder_bulletin_items(uuid[]) to authenticated;

alter table public.sunday_files
  add column if not exists kind text not null default 'sermon'
    check (kind in ('sermon', 'announcements'));

notify pgrst, 'reload schema';
