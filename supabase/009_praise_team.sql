-- ============================================================================
-- Migration 009: praise team
--
-- The team's members and contacts, a song library with files (words and music,
-- ProPresenter files and images), and who is on stage with which songs each
-- Sunday. Used by the iPhone app and by praise.html on the website.
--
-- WHO CAN DO WHAT
--   Approved members ........ see each Sunday's names, parts and song titles only
--   Praise team ............. also see contacts, songs and song files
--   Praise team "editors" ... also change songs, files and each Sunday
--   Leaders, Pastors ........ everything, including the member list and who is an editor
--
-- A team member is recognised by the app account chosen for them in the list
-- (profile_id). Without one, they are on the list but cannot open team pages.
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Run 008_sunday_plans.sql first. Safe to run more than once.
--
-- Additive only: new tables, functions and storage policies. Nothing existing
-- is changed.
-- ============================================================================

-- 1. TABLES
-- ----------------------------------------------------------------------------
create table if not exists public.praise_members (
  id uuid primary key default gen_random_uuid(),
  profile_id uuid unique references public.profiles(id) on delete set null,
  full_name text not null check (char_length(btrim(full_name)) between 1 and 100),
  parts text not null default '' check (char_length(parts) <= 200),  -- "Vocals, Guitar"
  phone text not null default '' check (char_length(phone) <= 40),
  email text not null default '' check (char_length(email) <= 200),
  can_edit boolean not null default false,
  is_active boolean not null default true,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.praise_songs (
  id uuid primary key default gen_random_uuid(),
  title text not null check (char_length(btrim(title)) between 1 and 200),
  artist text not null default '' check (char_length(artist) <= 200),
  song_key text not null default '' check (char_length(song_key) <= 20),
  notes text not null default '' check (char_length(notes) <= 2000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

-- A file in the private "member-files" bucket, or a web link.
create table if not exists public.praise_song_files (
  id uuid primary key default gen_random_uuid(),
  song_id uuid not null references public.praise_songs(id) on delete cascade,
  kind text not null check (kind in ('sheet', 'propresenter')),  -- words and music / ProPresenter and images
  title text not null check (char_length(btrim(title)) between 1 and 200),
  storage_path text not null default ''
    check (storage_path = '' or storage_path ~ '^praise/[0-9a-f-]{36}/[A-Za-z0-9._-]+$'),
  file_name text not null default '' check (char_length(file_name) <= 200),
  size_bytes bigint not null default 0 check (size_bytes >= 0),
  link text not null default '' check (link = '' or (link ~ '^https://[^[:space:]]+$' and char_length(link) <= 2000)),
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  constraint praise_song_files_file_or_link check ((storage_path = '') <> (link = ''))
);
create index if not exists idx_praise_song_files_song on public.praise_song_files(song_id, created_at);
create unique index if not exists idx_praise_song_files_path
  on public.praise_song_files(storage_path) where storage_path <> '';

-- Each Sunday. Names and titles are copied here, so every member can see them without
-- seeing the contact list or song library, and past Sundays keep them after a deletion.
create table if not exists public.praise_lineup (
  id uuid primary key default gen_random_uuid(),
  service_date date not null check (extract(isodow from service_date) = 7),
  member_id uuid references public.praise_members(id) on delete set null,  -- empty for a guest
  member_name text not null check (char_length(btrim(member_name)) between 1 and 100),
  part text not null default '' check (char_length(part) <= 100),
  sort_order integer not null default 0
);
create index if not exists idx_praise_lineup_date on public.praise_lineup(service_date, sort_order);

create table if not exists public.praise_set_songs (
  id uuid primary key default gen_random_uuid(),
  service_date date not null check (extract(isodow from service_date) = 7),
  song_id uuid references public.praise_songs(id) on delete set null,
  song_title text not null check (char_length(btrim(song_title)) between 1 and 200),
  song_key text not null default '' check (char_length(song_key) <= 20),
  sort_order integer not null default 0
);
create index if not exists idx_praise_set_songs_date on public.praise_set_songs(service_date, sort_order);

drop trigger if exists trg_praise_members_updated_at on public.praise_members;
create trigger trg_praise_members_updated_at
  before update on public.praise_members
  for each row execute function public.set_updated_at();

drop trigger if exists trg_praise_songs_updated_at on public.praise_songs;
create trigger trg_praise_songs_updated_at
  before update on public.praise_songs
  for each row execute function public.set_updated_at();


-- 2. WHO SOMEONE IS
-- ----------------------------------------------------------------------------
create or replace function public.is_praise_team()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_leader_or_admin()
      or (public.is_approved() and exists (
            select 1 from public.praise_members where profile_id = auth.uid() and is_active));
$$;

create or replace function public.can_edit_praise()
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_leader_or_admin()
      or (public.is_approved() and exists (
            select 1 from public.praise_members where profile_id = auth.uid() and is_active and can_edit));
$$;

revoke execute on function public.is_praise_team() from public, anon;
revoke execute on function public.can_edit_praise() from public, anon;
grant execute on function public.is_praise_team() to authenticated;
grant execute on function public.can_edit_praise() to authenticated;


-- 3. ACCESS RULES
-- ----------------------------------------------------------------------------
alter table public.praise_members enable row level security;
alter table public.praise_songs enable row level security;
alter table public.praise_song_files enable row level security;
alter table public.praise_lineup enable row level security;
alter table public.praise_set_songs enable row level security;

drop policy if exists "Praise team reads members" on public.praise_members;
create policy "Praise team reads members"
  on public.praise_members for select to authenticated
  using (public.is_praise_team());
drop policy if exists "Leaders manage praise members" on public.praise_members;
create policy "Leaders manage praise members"
  on public.praise_members for all to authenticated
  using (public.is_leader_or_admin()) with check (public.is_leader_or_admin());

drop policy if exists "Praise team reads songs" on public.praise_songs;
create policy "Praise team reads songs"
  on public.praise_songs for select to authenticated
  using (public.is_praise_team());
drop policy if exists "Praise editors manage songs" on public.praise_songs;
create policy "Praise editors manage songs"
  on public.praise_songs for all to authenticated
  using (public.can_edit_praise()) with check (public.can_edit_praise());

drop policy if exists "Praise team reads song files" on public.praise_song_files;
create policy "Praise team reads song files"
  on public.praise_song_files for select to authenticated
  using (public.is_praise_team());
drop policy if exists "Praise editors manage song files" on public.praise_song_files;
create policy "Praise editors manage song files"
  on public.praise_song_files for all to authenticated
  using (public.can_edit_praise()) with check (public.can_edit_praise());

drop policy if exists "Approved members read lineup" on public.praise_lineup;
create policy "Approved members read lineup"
  on public.praise_lineup for select to authenticated
  using (public.is_approved());
drop policy if exists "Praise editors manage lineup" on public.praise_lineup;
create policy "Praise editors manage lineup"
  on public.praise_lineup for all to authenticated
  using (public.can_edit_praise()) with check (public.can_edit_praise());

drop policy if exists "Approved members read set songs" on public.praise_set_songs;
create policy "Approved members read set songs"
  on public.praise_set_songs for select to authenticated
  using (public.is_approved());
drop policy if exists "Praise editors manage set songs" on public.praise_set_songs;
create policy "Praise editors manage set songs"
  on public.praise_set_songs for all to authenticated
  using (public.can_edit_praise()) with check (public.can_edit_praise());

revoke all on public.praise_members, public.praise_songs, public.praise_song_files,
  public.praise_lineup, public.praise_set_songs from anon;
grant select, insert, update, delete on public.praise_members, public.praise_songs,
  public.praise_song_files, public.praise_lineup, public.praise_set_songs to authenticated;


-- 4. KEEPING THE COPIED NAMES RIGHT
-- ----------------------------------------------------------------------------
-- A corrected name or title also changes on the Sundays that use it.
create or replace function public.sync_praise_names()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if tg_table_name = 'praise_members' then
    update praise_lineup set member_name = new.full_name where member_id = new.id;
  else
    update praise_set_songs set song_title = new.title where song_id = new.id;
  end if;
  return null;
end;
$$;
revoke execute on function public.sync_praise_names() from public, anon, authenticated;

drop trigger if exists trg_praise_member_renamed on public.praise_members;
create trigger trg_praise_member_renamed
  after update of full_name on public.praise_members
  for each row when (old.full_name is distinct from new.full_name)
  execute function public.sync_praise_names();

drop trigger if exists trg_praise_song_renamed on public.praise_songs;
create trigger trg_praise_song_renamed
  after update of title on public.praise_songs
  for each row when (old.title is distinct from new.title)
  execute function public.sync_praise_names();


-- 5. SAVING A SUNDAY
-- ----------------------------------------------------------------------------
-- Replaces a Sunday's people and songs together, so a dropped connection can never
-- leave half of one. Runs with the caller's own rights.
--   p_people: [{"member_id": uuid or null, "member_name": text, "part": text}, ...]
--   p_songs:  [{"song_id": uuid or null, "song_title": text, "song_key": text}, ...]
-- For someone on the list, or a song in the library, the current name or title is used
-- instead of the one sent.
create or replace function public.save_praise_sunday(p_date date, p_people jsonb, p_songs jsonb)
returns void
language plpgsql
security invoker
set search_path = public
as $$
begin
  if not can_edit_praise() then
    raise exception 'Only leaders and praise team editors can change this.' using errcode = '42501';
  end if;
  if jsonb_array_length(p_people) > 60 or jsonb_array_length(p_songs) > 60 then
    raise exception 'That is too many for one Sunday.';
  end if;
  perform pg_advisory_xact_lock(hashtext('praise-sunday'), p_date - date '2000-01-01');

  delete from praise_lineup where service_date = p_date;
  delete from praise_set_songs where service_date = p_date;

  insert into praise_lineup (service_date, member_id, member_name, part, sort_order)
  select p_date, m.id, coalesce(m.full_name, btrim(e.item ->> 'member_name'), ''),
         btrim(coalesce(e.item ->> 'part', '')), e.position::integer
    from jsonb_array_elements(p_people) with ordinality as e(item, position)
    left join praise_members m on m.id = nullif(e.item ->> 'member_id', '')::uuid;

  insert into praise_set_songs (service_date, song_id, song_title, song_key, sort_order)
  select p_date, s.id, coalesce(s.title, btrim(e.item ->> 'song_title'), ''), btrim(coalesce(e.item ->> 'song_key', '')), e.position::integer
    from jsonb_array_elements(p_songs) with ordinality as e(item, position)
    left join praise_songs s on s.id = nullif(e.item ->> 'song_id', '')::uuid;
end;
$$;
revoke execute on function public.save_praise_sunday(date, jsonb, jsonb) from public, anon;
grant execute on function public.save_praise_sunday(date, jsonb, jsonb) to authenticated;


-- 6. SONG FILES
-- ----------------------------------------------------------------------------
-- The "praise" folder of the private bucket from migration 008.
drop policy if exists "Praise team opens song files" on storage.objects;
create policy "Praise team opens song files"
  on storage.objects for select to authenticated
  using (bucket_id = 'member-files' and (storage.foldername(name))[1] = 'praise' and public.is_praise_team());

drop policy if exists "Praise editors upload song files" on storage.objects;
create policy "Praise editors upload song files"
  on storage.objects for insert to authenticated
  with check (bucket_id = 'member-files' and (storage.foldername(name))[1] = 'praise' and public.can_edit_praise());

drop policy if exists "Praise editors delete song files" on storage.objects;
create policy "Praise editors delete song files"
  on storage.objects for delete to authenticated
  using (bucket_id = 'member-files' and (storage.foldername(name))[1] = 'praise' and public.can_edit_praise());

notify pgrst, 'reload schema';
