-- ============================================================================
-- Migration 018: Adult / CYA / Youth at sign-up, leaders' own groups, groups on events
--
--   1. Adult, CYA and Youth are ordinary groups that people choose from when they join.
--      The existing CYA group is used as it is, with its members. Adult and Youth are
--      added if they are not there yet.
--   2. Leaders can create their own groups, such as "Retreat Team", outside a ministry.
--   3. Each event can list the groups it is for, so leaders see who has not answered.
--
-- WHO CAN DO WHAT (new here)
--   New members ........ choose one of the three when they join. It counts once a
--                        Pastor approves the account
--   Approved members ... choose one if they are in none yet. After that a leader changes it
--   Leaders, Pastors ... create, rename and delete their own groups
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Run 013_groups_in_ministries.sql first. Safe to run more than once.
--
-- Additive only: three columns, two groups, two functions, one trigger and three rules.
-- No existing rule, group, membership or event is changed.
-- ============================================================================

alter table public.groups
  add column if not exists signup_key text unique check (signup_key in ('adult', 'cya', 'youth')),
  add column if not exists is_custom boolean not null default false;

alter table public.church_events
  add column if not exists group_ids uuid[] not null default '{}';

-- Use a group that is already there under that name; otherwise add one.
update public.groups set signup_key = 'cya'
 where id = (select id from public.groups where parent_id is null and name ilike 'CYA%' order by created_at limit 1)
   and not exists (select 1 from public.groups where signup_key = 'cya');
update public.groups set signup_key = 'adult'
 where id = (select id from public.groups where parent_id is null and lower(name) in ('adult', 'adults') order by created_at limit 1)
   and not exists (select 1 from public.groups where signup_key = 'adult');
update public.groups set signup_key = 'youth'
 where id = (select id from public.groups where parent_id is null and lower(name) in ('youth', 'youth group') order by created_at limit 1)
   and not exists (select 1 from public.groups where signup_key = 'youth');

insert into public.groups (name, description, signup_key)
select v.name, v.description, v.key
  from (values
    ('Adult', 'Adults of Living Way.', 'adult'),
    ('CYA', 'College & Young Adults.', 'cya'),
    ('Youth', 'Youth of Living Way.', 'youth')
  ) as v(name, description, key)
 where not exists (select 1 from public.groups g where g.signup_key = v.key);

-- Puts a new account in the group chosen on the sign-up form. Runs after on_auth_user_created,
-- which creates the profile (triggers run in order of their names).
create or replace function public.add_new_user_to_group()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  insert into group_members (group_id, user_id)
  select g.id, p.id
    from groups g, profiles p
   where g.signup_key = new.raw_user_meta_data ->> 'signup_group' and p.id = new.id
  on conflict do nothing;
  return new;
exception when others then
  -- Joining must never fail because of the group; a leader can add it later.
  return new;
end;
$$;
revoke all on function public.add_new_user_to_group() from public, anon, authenticated;

drop trigger if exists on_auth_user_created_group on auth.users;
create trigger on_auth_user_created_group
  after insert on auth.users
  for each row execute function public.add_new_user_to_group();

-- For members who joined before this. Works once: only while they are in none of the three.
create or replace function public.choose_my_group(p_key text)
returns uuid
language plpgsql
security definer
set search_path = public
as $$
declare
  v_group uuid;
begin
  if not public.is_approved() then
    raise exception 'Only approved members can choose a group.' using errcode = '42501';
  end if;
  -- One at a time per member, so two taps cannot choose two groups.
  perform 1 from profiles where id = auth.uid() for update;
  if exists (
    select 1 from group_members m join groups g on g.id = m.group_id
     where m.user_id = auth.uid() and g.signup_key is not null
  ) then
    raise exception 'You are already in a group. Please ask a leader to change it.' using errcode = '23514';
  end if;
  select id into v_group from groups where signup_key = p_key;
  if v_group is null then
    raise exception 'That group was not found.' using errcode = '23514';
  end if;
  insert into group_members (group_id, user_id) values (v_group, auth.uid()) on conflict do nothing;
  return v_group;
end;
$$;
revoke all on function public.choose_my_group(text) from public, anon;
grant execute on function public.choose_my_group(text) to authenticated;

-- Leaders' own groups. Ministries and the three sign-up groups stay with Pastors / Admins.
drop policy if exists "Church leaders add their own groups" on public.groups;
create policy "Church leaders add their own groups"
  on public.groups for insert to authenticated
  with check (public.is_leader_or_admin() and is_custom and parent_id is null and signup_key is null);

drop policy if exists "Church leaders change their own groups" on public.groups;
create policy "Church leaders change their own groups"
  on public.groups for update to authenticated
  using (public.is_leader_or_admin() and is_custom and parent_id is null and signup_key is null)
  with check (public.is_leader_or_admin() and is_custom and parent_id is null and signup_key is null);

drop policy if exists "Church leaders delete their own groups" on public.groups;
create policy "Church leaders delete their own groups"
  on public.groups for delete to authenticated
  using (public.is_leader_or_admin() and is_custom and parent_id is null and signup_key is null);

notify pgrst, 'reload schema';
