-- ============================================================================
-- Migration 003: changeable site photos (website home page + iPhone app)
--
-- Lets approved leaders and pastors replace the home page background photo and
-- the background photo of each home page box. Both the website (site-images.js)
-- and the iPhone app (/Users/ron/tpvcapp) read and write these.
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. It is safe to run more than once.
--
-- Additive only: creates one new table and one new storage bucket. It does not
-- change any existing table, column, policy, or function.
-- Requires the helpers from schema.sql: is_leader_or_admin(), set_updated_at().
-- ============================================================================

-- 1. Which photo is shown in which place ("slot")
-- ----------------------------------------------------------------------------
-- Slots in use: home_hero, home_about, home_join, home_ministries, home_events,
-- home_contact. A slot with no row shows the built-in default.
create table if not exists public.site_images (
  slot text primary key
    check (slot ~ '^[a-z0-9_]{1,40}$'),
  image_url text not null
    check (image_url like 'https://rojcxodnxmibfuzfffak.supabase.co/storage/v1/object/public/site-images/%'),
  storage_path text not null default '',
  updated_by uuid references public.profiles(id) on delete set null,
  updated_at timestamptz not null default now()
);

drop trigger if exists trg_site_images_updated_at on public.site_images;
create trigger trg_site_images_updated_at
  before update on public.site_images
  for each row execute function public.set_updated_at();

alter table public.site_images enable row level security;

-- Everyone, signed in or not, can see which photos to show.
drop policy if exists "Anyone can read site images" on public.site_images;
create policy "Anyone can read site images"
  on public.site_images for select
  using (true);

-- Only approved leaders and pastors / admins can change them.
drop policy if exists "Leaders and admins manage site images" on public.site_images;
create policy "Leaders and admins manage site images"
  on public.site_images for all
  using (public.is_leader_or_admin())
  with check (public.is_leader_or_admin());

grant select on public.site_images to anon, authenticated;
grant insert, update, delete on public.site_images to authenticated;


-- 2. Where the photo files are kept
-- ----------------------------------------------------------------------------
-- A public bucket: anyone with the link can view a photo (they are shown on the
-- public home page), but only leaders and pastors can add or remove files.
-- Files are limited to 5 MB and to JPEG / PNG / WebP.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'site-images',
  'site-images',
  true,
  5242880,
  array['image/jpeg', 'image/png', 'image/webp']
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "Leaders and admins list site image files" on storage.objects;
create policy "Leaders and admins list site image files"
  on storage.objects for select
  to authenticated
  using (bucket_id = 'site-images' and public.is_leader_or_admin());

drop policy if exists "Leaders and admins upload site image files" on storage.objects;
create policy "Leaders and admins upload site image files"
  on storage.objects for insert
  to authenticated
  with check (bucket_id = 'site-images' and public.is_leader_or_admin());

drop policy if exists "Leaders and admins replace site image files" on storage.objects;
create policy "Leaders and admins replace site image files"
  on storage.objects for update
  to authenticated
  using (bucket_id = 'site-images' and public.is_leader_or_admin())
  with check (bucket_id = 'site-images' and public.is_leader_or_admin());

drop policy if exists "Leaders and admins delete site image files" on storage.objects;
create policy "Leaders and admins delete site image files"
  on storage.objects for delete
  to authenticated
  using (bucket_id = 'site-images' and public.is_leader_or_admin());
