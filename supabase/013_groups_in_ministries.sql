-- ============================================================================
-- Migration 013: groups inside a ministry, and church leaders managing members
--
-- "Small Groups", "CYA" and "Worship & Media Team" can each hold their own groups,
-- such as Small Groups > Dublin. A group inside a ministry has its own members,
-- meetings and study materials, exactly like any other group (migration 011).
--
-- WHO CAN DO WHAT (new here)
--   Leaders, Pastors ... create, rename and delete groups inside a ministry, add and
--                        remove members of any group, and choose group leaders
--   Pastors / Admins ... also add, rename and delete the ministries themselves, as before
-- Before this, only Pastors / Admins could change groups and their members.
-- What members and group leaders may see and do is unchanged.
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Run 011_small_groups.sql first. Safe to run more than once.
--
-- Additive only: one new column, one trigger and five new rules. No existing rule,
-- group or membership is changed.
-- ============================================================================

-- Empty for a ministry. "restrict": a ministry cannot be deleted while it still holds groups.
alter table public.groups
  add column if not exists parent_id uuid references public.groups(id) on delete restrict;
create index if not exists idx_groups_parent on public.groups(parent_id);

-- One level only: a ministry holds groups, and a group does not hold more groups.
create or replace function public.check_group_parent()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  if new.parent_id is not null and (
       new.parent_id = new.id
       or exists (select 1 from groups where id = new.parent_id and parent_id is not null)
       or exists (select 1 from groups where parent_id = new.id)
     ) then
    raise exception 'A group can only be placed directly inside a ministry.' using errcode = '23514';
  end if;
  return new;
end;
$$;

drop trigger if exists trg_groups_check_parent on public.groups;
create trigger trg_groups_check_parent
  before insert or update of parent_id on public.groups
  for each row execute function public.check_group_parent();

drop policy if exists "Church leaders add groups inside a ministry" on public.groups;
create policy "Church leaders add groups inside a ministry"
  on public.groups for insert to authenticated
  with check (public.is_leader_or_admin() and parent_id is not null);

drop policy if exists "Church leaders change groups inside a ministry" on public.groups;
create policy "Church leaders change groups inside a ministry"
  on public.groups for update to authenticated
  using (public.is_leader_or_admin() and parent_id is not null)
  with check (public.is_leader_or_admin() and parent_id is not null);

drop policy if exists "Church leaders delete groups inside a ministry" on public.groups;
create policy "Church leaders delete groups inside a ministry"
  on public.groups for delete to authenticated
  using (public.is_leader_or_admin() and parent_id is not null);

drop policy if exists "Church leaders manage group members" on public.group_members;
create policy "Church leaders manage group members"
  on public.group_members for all to authenticated
  using (public.is_leader_or_admin()) with check (public.is_leader_or_admin());

drop policy if exists "Church leaders choose group leaders" on public.group_leaders;
create policy "Church leaders choose group leaders"
  on public.group_leaders for all to authenticated
  using (public.is_leader_or_admin()) with check (public.is_leader_or_admin());

notify pgrst, 'reload schema';
