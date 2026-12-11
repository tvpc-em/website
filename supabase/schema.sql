-- ============================================================================
-- Living Way (TVPC English Ministry) — Members Portal Database Schema & RLS
-- Run this entire script once in the Supabase Dashboard -> SQL Editor.
-- ============================================================================

-- 1. TABLES
-- ----------------------------------------------------------------------------

-- Member profiles (1-to-1 with Supabase Auth users)
create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  email text not null unique,
  full_name text not null default '',
  role text not null default 'member' check (role in ('member', 'leader', 'admin')),
  status text not null default 'pending' check (status in ('pending', 'approved', 'suspended')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- Small groups / ministry teams
create table if not exists public.groups (
  id uuid primary key default gen_random_uuid(),
  name text not null unique,
  description text not null default '',
  created_at timestamptz not null default now()
);

-- Many-to-many membership between profiles and groups
create table if not exists public.group_members (
  group_id uuid not null references public.groups(id) on delete cascade,
  user_id uuid not null references public.profiles(id) on delete cascade,
  added_at timestamptz not null default now(),
  primary key (group_id, user_id)
);

-- Pre-approved email allowlist (instant approval + role/group assignment on first sign-in)
create table if not exists public.preapproved_emails (
  email text primary key,
  role text not null default 'member' check (role in ('member', 'leader', 'admin')),
  group_ids uuid[] not null default '{}',
  note text not null default '',
  created_at timestamptz not null default now()
);

-- Shared resources: Google Docs, Sheets, Drive folders, Schedules, Retreat Plans, Announcements
create table if not exists public.resources (
  id uuid primary key default gen_random_uuid(),
  title text not null,
  description text not null default '',
  category text not null default 'doc'
    check (category in ('schedule', 'retreat', 'doc', 'sheet', 'drive', 'announcement', 'other')),
  url text not null default '',
  visibility text not null default 'members'
    check (visibility in ('members', 'leaders', 'group')),
  group_id uuid references public.groups(id) on delete cascade,
  pinned boolean not null default false,
  created_by uuid references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint resources_group_visibility_check check (
    (visibility = 'group' and group_id is not null)
    or (visibility <> 'group' and group_id is null)
  )
);

create index if not exists idx_group_members_user_id on public.group_members(user_id);
create index if not exists idx_resources_visibility on public.resources(visibility);
create index if not exists idx_resources_group_id on public.resources(group_id);


-- 2. HELPER FUNCTIONS (SECURITY DEFINER to avoid RLS recursion)
-- ----------------------------------------------------------------------------

create or replace function public.is_approved()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid()
      and status = 'approved'
  );
$$;

create or replace function public.is_leader_or_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid()
      and status = 'approved'
      and role in ('leader', 'admin')
  );
$$;

create or replace function public.is_admin()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1 from public.profiles
    where id = auth.uid()
      and status = 'approved'
      and role = 'admin'
  );
$$;

create or replace function public.is_in_group(target_group_id uuid)
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select exists (
    select 1
    from public.group_members gm
    join public.profiles p on p.id = gm.user_id
    where gm.group_id = target_group_id
      and gm.user_id = auth.uid()
      and p.status = 'approved'
  );
$$;


-- 3. TRIGGERS (Auto-create profile on sign-up + prevent self role escalation)
-- ----------------------------------------------------------------------------

create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_profiles_updated_at on public.profiles;
create trigger trg_profiles_updated_at
  before update on public.profiles
  for each row execute function public.set_updated_at();

drop trigger if exists trg_resources_updated_at on public.resources;
create trigger trg_resources_updated_at
  before update on public.resources
  for each row execute function public.set_updated_at();

-- Prevent non-admins from modifying their own role, status, or email
create or replace function public.guard_profile_update()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if not public.is_admin() then
    if new.role is distinct from old.role
       or new.status is distinct from old.status
       or new.email is distinct from old.email then
      raise exception 'Only administrators can change role, status, or email.';
    end if;
  end if;
  return new;
end;
$$;

drop trigger if exists trg_guard_profile_update on public.profiles;
create trigger trg_guard_profile_update
  before update on public.profiles
  for each row execute function public.guard_profile_update();

-- Automatically create a profile when a user signs in for the first time.
-- If their email is in preapproved_emails, approve them immediately and assign role & groups.
create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_email text;
  v_name text;
  v_pre record;
  v_gid uuid;
begin
  v_email := lower(trim(coalesce(new.email, '')));
  v_name := coalesce(
    new.raw_user_meta_data ->> 'full_name',
    new.raw_user_meta_data ->> 'name',
    split_part(v_email, '@', 1)
  );

  select * into v_pre
  from public.preapproved_emails
  where lower(trim(email)) = v_email
  limit 1;

  if found then
    insert into public.profiles (id, email, full_name, role, status)
    values (new.id, v_email, v_name, v_pre.role, 'approved')
    on conflict (id) do nothing;

    if v_pre.group_ids is not null then
      foreach v_gid in array v_pre.group_ids loop
        insert into public.group_members (group_id, user_id)
        values (v_gid, new.id)
        on conflict do nothing;
      end loop;
    end if;
  else
    insert into public.profiles (id, email, full_name, role, status)
    values (new.id, v_email, v_name, 'member', 'pending')
    on conflict (id) do nothing;
  end if;

  return new;
end;
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Normalize preapproved emails to lowercase automatically
create or replace function public.normalize_preapproved_email()
returns trigger
language plpgsql
as $$
begin
  new.email = lower(trim(new.email));
  return new;
end;
$$;

drop trigger if exists trg_normalize_preapproved_email on public.preapproved_emails;
create trigger trg_normalize_preapproved_email
  before insert or update on public.preapproved_emails
  for each row execute function public.normalize_preapproved_email();


-- 4. ROW-LEVEL SECURITY (RLS) POLICIES
-- ----------------------------------------------------------------------------

alter table public.profiles enable row level security;
alter table public.groups enable row level security;
alter table public.group_members enable row level security;
alter table public.preapproved_emails enable row level security;
alter table public.resources enable row level security;

-- PROFILES policies
drop policy if exists "Users can read own profile" on public.profiles;
create policy "Users can read own profile"
  on public.profiles for select
  using (id = auth.uid());

drop policy if exists "Leaders and admins can read all profiles" on public.profiles;
create policy "Leaders and admins can read all profiles"
  on public.profiles for select
  using (public.is_leader_or_admin());

drop policy if exists "Users can update own display name" on public.profiles;
create policy "Users can update own display name"
  on public.profiles for update
  using (id = auth.uid())
  with check (id = auth.uid());

drop policy if exists "Admins can update any profile" on public.profiles;
create policy "Admins can update any profile"
  on public.profiles for update
  using (public.is_admin())
  with check (public.is_admin());

-- GROUPS policies
drop policy if exists "Members can read their own groups" on public.groups;
create policy "Members can read their own groups"
  on public.groups for select
  using (public.is_in_group(id) or public.is_leader_or_admin());

drop policy if exists "Admins can manage groups" on public.groups;
create policy "Admins can manage groups"
  on public.groups for all
  using (public.is_admin())
  with check (public.is_admin());

-- GROUP_MEMBERS policies
drop policy if exists "Members can read own group memberships" on public.group_members;
create policy "Members can read own group memberships"
  on public.group_members for select
  using (user_id = auth.uid() or public.is_leader_or_admin());

drop policy if exists "Admins can manage group memberships" on public.group_members;
create policy "Admins can manage group memberships"
  on public.group_members for all
  using (public.is_admin())
  with check (public.is_admin());

-- PREAPPROVED_EMAILS policies (Admins only)
drop policy if exists "Admins can manage preapproved emails" on public.preapproved_emails;
create policy "Admins can manage preapproved emails"
  on public.preapproved_emails for all
  using (public.is_admin())
  with check (public.is_admin());

-- RESOURCES policies
drop policy if exists "Approved members can read permitted resources" on public.resources;
create policy "Approved members can read permitted resources"
  on public.resources for select
  using (
    (visibility = 'members' and public.is_approved())
    or (visibility = 'leaders' and public.is_leader_or_admin())
    or (visibility = 'group' and (public.is_admin() or public.is_in_group(group_id)))
  );

drop policy if exists "Leaders and admins can insert resources" on public.resources;
create policy "Leaders and admins can insert resources"
  on public.resources for insert
  with check (
    public.is_admin()
    or (
      public.is_leader_or_admin()
      and (
        visibility in ('members', 'leaders')
        or (visibility = 'group' and public.is_in_group(group_id))
      )
    )
  );

drop policy if exists "Leaders and admins can update resources" on public.resources;
create policy "Leaders and admins can update resources"
  on public.resources for update
  using (
    public.is_admin()
    or (
      public.is_leader_or_admin()
      and (
        visibility in ('members', 'leaders')
        or (visibility = 'group' and public.is_in_group(group_id))
      )
    )
  )
  with check (
    public.is_admin()
    or (
      public.is_leader_or_admin()
      and (
        visibility in ('members', 'leaders')
        or (visibility = 'group' and public.is_in_group(group_id))
      )
    )
  );

drop policy if exists "Leaders and admins can delete resources" on public.resources;
create policy "Leaders and admins can delete resources"
  on public.resources for delete
  using (
    public.is_admin()
    or (
      public.is_leader_or_admin()
      and (
        visibility in ('members', 'leaders')
        or (visibility = 'group' and public.is_in_group(group_id))
      )
    )
  );


-- 5. OPTIONAL STARTER GROUPS (Safe to edit or delete from the Admin Panel)
-- ----------------------------------------------------------------------------
insert into public.groups (name, description) values
  ('Small Groups', 'Bi-weekly small group discussions, notes, and prayer lists.'),
  ('CYA – College & Young Adults', 'College & Young Adults fellowship, study notes, and schedules.'),
  ('Worship & Media Team', 'Sunday setlists, volunteer schedules, and media guides.')
on conflict (name) do nothing;


-- 6. BOOTSTRAP YOUR FIRST PASTOR / ADMIN ACCOUNT
-- ----------------------------------------------------------------------------
-- Replace 'your-email@example.com' with your own email address and run this line
-- (before or after your first sign-in):
--
-- insert into public.preapproved_emails (email, role, note)
-- values ('your-email@example.com', 'admin', 'Initial Pastor / Admin')
-- on conflict (email) do update set role = 'admin';
--
-- If you ALREADY signed in once and see "Pending Approval", run this instead:
--
-- update public.profiles
-- set role = 'admin', status = 'approved'
-- where email = 'your-email@example.com';
