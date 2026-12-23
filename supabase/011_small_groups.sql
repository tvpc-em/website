-- ============================================================================
-- Migration 011: small group pages
--
-- Meetings, study materials and group leaders for the groups in schema.sql. Used
-- by the iPhone app and by my-groups.html on the website.
--
-- WHO CAN DO WHAT
--   Approved members ........ see every group's name and description
--   Members of a group ...... also see its members, meetings and study materials
--   Its group leaders ....... also change its meetings and study materials
--   Leaders, Pastors ........ see and change those for every group
--   Pastors / Admins ........ also choose members and group leaders, as before
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Run 008_sunday_plans.sql first. Safe to run more than once.
--
-- Additive only: three new tables, three functions, storage policies, and two new
-- read rules on existing tables (group names for approved members, and the member
-- list for people in the same group). No existing rule, table or column is changed.
-- ============================================================================

-- 1. TABLES
-- ----------------------------------------------------------------------------
-- Separate from group_members because the website's Admin Panel rewrites a person's
-- memberships when it saves them. Counts only while the person is in the group.
create table if not exists public.group_leaders (
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (group_id, user_id)
);

create table if not exists public.group_meetings (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  -- Shared by meetings added together as "every week" or "every two weeks".
  series_id uuid,
  title text not null default '' check (char_length(title) <= 200),
  starts_at timestamptz not null,
  ends_at timestamptz,
  location text not null default '' check (char_length(location) <= 300),
  notes text not null default '' check (char_length(notes) <= 3000),
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint group_meetings_times_in_order check (ends_at is null or ends_at > starts_at)
);
create index if not exists idx_group_meetings_start on public.group_meetings(group_id, starts_at);

drop trigger if exists trg_group_meetings_updated_at on public.group_meetings;
create trigger trg_group_meetings_updated_at
  before update on public.group_meetings
  for each row execute function public.set_updated_at();

-- A file in the private "member-files" bucket, or a web link.
create table if not exists public.group_files (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.groups(id) on delete cascade,
  title text not null check (char_length(btrim(title)) between 1 and 200),
  storage_path text not null default ''
    check (storage_path = '' or storage_path ~ '^groups/[0-9a-f-]{36}/[A-Za-z0-9._-]+$'),
  file_name text not null default '' check (char_length(file_name) <= 200),
  size_bytes bigint not null default 0 check (size_bytes >= 0),
  link text not null default '' check (link = '' or (link ~ '^https://[^[:space:]]+$' and char_length(link) <= 2000)),
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint group_files_file_or_link check ((storage_path = '') <> (link = '')),
  constraint group_files_own_folder check (storage_path = '' or split_part(storage_path, '/', 2) = group_id::text)
);
create index if not exists idx_group_files_group on public.group_files(group_id, created_at);
create unique index if not exists idx_group_files_path
  on public.group_files(storage_path) where storage_path <> '';


-- 2. WHO SOMEONE IS
-- ----------------------------------------------------------------------------
create or replace function public.is_group_leader(target_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_in_group(target_group_id)
     and exists (select 1 from public.group_leaders
                  where group_id = target_group_id and user_id = auth.uid());
$$;

create or replace function public.can_see_group(target_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_in_group(target_group_id) or public.is_leader_or_admin();
$$;

create or replace function public.can_manage_group(target_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_leader_or_admin() or public.is_group_leader(target_group_id);
$$;

revoke execute on function public.is_group_leader(uuid) from public, anon;
revoke execute on function public.can_see_group(uuid) from public, anon;
revoke execute on function public.can_manage_group(uuid) from public, anon;
grant execute on function public.is_group_leader(uuid) to authenticated;
grant execute on function public.can_see_group(uuid) to authenticated;
grant execute on function public.can_manage_group(uuid) to authenticated;


-- 3. ACCESS RULES
-- ----------------------------------------------------------------------------
drop policy if exists "Approved members read group names" on public.groups;
create policy "Approved members read group names"
  on public.groups for select to authenticated
  using (public.is_approved());

drop policy if exists "Members read their group's member list" on public.group_members;
create policy "Members read their group's member list"
  on public.group_members for select to authenticated
  using (public.is_in_group(group_id));

alter table public.group_leaders enable row level security;
alter table public.group_meetings enable row level security;
alter table public.group_files enable row level security;

drop policy if exists "Group reads its leaders" on public.group_leaders;
create policy "Group reads its leaders"
  on public.group_leaders for select to authenticated
  using (public.can_see_group(group_id));
drop policy if exists "Admins choose group leaders" on public.group_leaders;
create policy "Admins choose group leaders"
  on public.group_leaders for all to authenticated
  using (public.is_admin()) with check (public.is_admin());

drop policy if exists "Group reads its meetings" on public.group_meetings;
create policy "Group reads its meetings"
  on public.group_meetings for select to authenticated
  using (public.can_see_group(group_id));
drop policy if exists "Group leaders manage meetings" on public.group_meetings;
create policy "Group leaders manage meetings"
  on public.group_meetings for all to authenticated
  using (public.can_manage_group(group_id)) with check (public.can_manage_group(group_id));

drop policy if exists "Group reads its files" on public.group_files;
create policy "Group reads its files"
  on public.group_files for select to authenticated
  using (public.can_see_group(group_id));
drop policy if exists "Group leaders manage files" on public.group_files;
create policy "Group leaders manage files"
  on public.group_files for all to authenticated
  using (public.can_manage_group(group_id)) with check (public.can_manage_group(group_id));

revoke all on public.group_leaders, public.group_meetings, public.group_files from anon;
grant select, insert, update, delete
  on public.group_leaders, public.group_meetings, public.group_files to authenticated;


-- 4. STUDY MATERIAL FILES
-- ----------------------------------------------------------------------------
-- "groups/<group id>/..." in the private bucket from migration 008.
drop policy if exists "Group opens its files" on storage.objects;
create policy "Group opens its files"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'member-files' and (storage.foldername(name))[1] = 'groups'
    and exists (select 1 from public.groups g
                 where g.id::text = (storage.foldername(objects.name))[2] and public.can_see_group(g.id))
  );

drop policy if exists "Group leaders upload files" on storage.objects;
create policy "Group leaders upload files"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'member-files' and (storage.foldername(name))[1] = 'groups'
    and exists (select 1 from public.groups g
                 where g.id::text = (storage.foldername(objects.name))[2] and public.can_manage_group(g.id))
  );

drop policy if exists "Group leaders delete files" on storage.objects;
create policy "Group leaders delete files"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'member-files' and (storage.foldername(name))[1] = 'groups'
    and exists (select 1 from public.groups g
                 where g.id::text = (storage.foldername(objects.name))[2] and public.can_manage_group(g.id))
  );

notify pgrst, 'reload schema';
