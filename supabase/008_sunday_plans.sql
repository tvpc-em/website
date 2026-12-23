-- ============================================================================
-- Migration 008: this Sunday's service and sermon, with files
--
-- A members-only plan for each Sunday: a different service time or place when
-- there is one, the sermon's title, preacher, verses and description, and files
-- such as the presentation. Shown on the iPhone app's Home page. Leaders and
-- Pastors fill it in from the app or from sunday.html on the website.
--
-- This is separate from the public `sermons` table (the recordings on the
-- website's Sermons page), so a title entered early is not public.
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. It is safe to run more than once.
--
-- Additive only: two new tables and one new private storage bucket. It does not
-- change any existing table, column, policy, function or bucket.
-- Requires is_approved(), is_leader_or_admin() and set_updated_at() (schema.sql).
-- ============================================================================

-- 1. TABLES
-- ----------------------------------------------------------------------------
create table if not exists public.sunday_plans (
  service_date date primary key check (extract(isodow from service_date) = 7),
  -- Empty means "as usual": the app then shows the regular time and place.
  service_time text not null default '' check (char_length(service_time) <= 80),
  service_place text not null default '' check (char_length(service_place) <= 120),
  service_note text not null default '' check (char_length(service_note) <= 2000),
  sermon_title text not null default '' check (char_length(sermon_title) <= 200),
  preacher text not null default '' check (char_length(preacher) <= 120),
  -- One passage per line, such as "2 Peter 3:14-18".
  verses text not null default '' check (char_length(verses) <= 1000),
  sermon_description text not null default '' check (char_length(sermon_description) <= 5000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_sunday_plans_updated_at on public.sunday_plans;
create trigger trg_sunday_plans_updated_at
  before update on public.sunday_plans
  for each row execute function public.set_updated_at();

-- A file in the bucket below, or a web link (for example to Google Drive).
create table if not exists public.sunday_files (
  id uuid primary key default gen_random_uuid(),
  service_date date not null check (extract(isodow from service_date) = 7),
  title text not null check (char_length(btrim(title)) between 1 and 200),
  storage_path text not null default ''
    check (storage_path = '' or storage_path ~ '^sunday/[0-9]{4}-[0-9]{2}-[0-9]{2}/[A-Za-z0-9._-]+$'),
  file_name text not null default '' check (char_length(file_name) <= 200),
  size_bytes bigint not null default 0 check (size_bytes >= 0),
  link text not null default '' check (link = '' or (link ~ '^https://[^[:space:]]+$' and char_length(link) <= 2000)),
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint sunday_files_file_or_link check ((storage_path = '') <> (link = ''))
);
create index if not exists idx_sunday_files_date on public.sunday_files(service_date, created_at);
create unique index if not exists idx_sunday_files_path
  on public.sunday_files(storage_path) where storage_path <> '';


-- 2. WHO CAN DO WHAT
-- ----------------------------------------------------------------------------
-- Approved members can read. Approved leaders and pastors / admins can change.
-- Visitors who are not signed in, and members still waiting for approval, see nothing.
alter table public.sunday_plans enable row level security;
alter table public.sunday_files enable row level security;

drop policy if exists "Approved members read sunday plans" on public.sunday_plans;
create policy "Approved members read sunday plans"
  on public.sunday_plans for select to authenticated
  using (public.is_approved());

drop policy if exists "Leaders and admins manage sunday plans" on public.sunday_plans;
create policy "Leaders and admins manage sunday plans"
  on public.sunday_plans for all to authenticated
  using (public.is_leader_or_admin())
  with check (public.is_leader_or_admin());

drop policy if exists "Approved members read sunday files" on public.sunday_files;
create policy "Approved members read sunday files"
  on public.sunday_files for select to authenticated
  using (public.is_approved());

drop policy if exists "Leaders and admins manage sunday files" on public.sunday_files;
create policy "Leaders and admins manage sunday files"
  on public.sunday_files for all to authenticated
  using (public.is_leader_or_admin())
  with check (public.is_leader_or_admin());

revoke all on public.sunday_plans, public.sunday_files from anon;
grant select, insert, update, delete on public.sunday_plans, public.sunday_files to authenticated;


-- 3. WHERE THE FILES ARE KEPT
-- ----------------------------------------------------------------------------
-- A private bucket: files open only for people the policies below allow. Each kind
-- of file has its own top folder ("sunday" here), so later kinds can have their own
-- rules. Up to 50 MB per file, the most Supabase's free plan accepts.
insert into storage.buckets (id, name, public, file_size_limit)
values ('member-files', 'member-files', false, 52428800)
on conflict (id) do update
  set public = false,
      file_size_limit = excluded.file_size_limit;

drop policy if exists "Approved members open sunday files" on storage.objects;
create policy "Approved members open sunday files"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'member-files'
    and (storage.foldername(name))[1] = 'sunday'
    and public.is_approved()
  );

drop policy if exists "Leaders and admins upload sunday files" on storage.objects;
create policy "Leaders and admins upload sunday files"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'member-files'
    and (storage.foldername(name))[1] = 'sunday'
    and public.is_leader_or_admin()
  );

drop policy if exists "Leaders and admins delete sunday files" on storage.objects;
create policy "Leaders and admins delete sunday files"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'member-files'
    and (storage.foldername(name))[1] = 'sunday'
    and public.is_leader_or_admin()
  );

-- Make the new tables visible to the website and app right away.
notify pgrst, 'reload schema';
