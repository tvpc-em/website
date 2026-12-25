-- ============================================================================
-- Migration 020: photos in messages
--
-- WHO CAN DO WHAT
--   Leaders, Pastors ... add up to 4 photos to a message, and delete them with it
--   Approved members ... see the photos of messages they can read. They cannot send any
--   Visitors, pending .. nothing
--
-- The photos are in the private "member-files" storage (from 008), as
-- messages/<message id>/<photo id>.jpg. They are never on the public website.
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Run 019_messages.sql first. Safe to run more than once.
-- (If 019 is ever run again, run this again after it: they define the same sending rule.)
--
-- Adds one column and three storage rules, lets a message with photos have no text, and
-- replaces the sending rule from 019 with one that keeps photos to leaders.
-- ============================================================================

alter table public.messages
  add column if not exists photo_ids uuid[] not null default '{}' check (cardinality(photo_ids) <= 4);

alter table public.messages drop constraint if exists messages_body_check;
alter table public.messages add constraint messages_body_check
  check (char_length(body) <= 4000 and (btrim(body) <> '' or cardinality(photo_ids) > 0));

drop policy if exists "Leaders write to all, members to their group" on public.messages;
create policy "Leaders write to all, members to their group"
  on public.messages for insert to authenticated
  with check (
    public.is_leader_or_admin()
    or (
      public.is_approved() and not to_everyone and cardinality(group_ids) = 1
      and public.is_in_group(group_ids[1]) and cardinality(photo_ids) = 0
    )
  );

-- Members open a photo only when they can read its message: the message is looked up under their own rules.
drop policy if exists "Members open photos of their messages" on storage.objects;
create policy "Members open photos of their messages"
  on storage.objects for select to authenticated
  using (
    bucket_id = 'member-files' and (storage.foldername(name))[1] = 'messages'
    and (
      public.is_leader_or_admin()
      or exists (
        select 1 from public.messages m
         where m.id::text = (storage.foldername(objects.name))[2]
           and storage.objects.name = any (
             select 'messages/' || m.id || '/' || photo || '.jpg' from unnest(m.photo_ids) as photo
           )
      )
    )
  );

drop policy if exists "Leaders upload message photos" on storage.objects;
create policy "Leaders upload message photos"
  on storage.objects for insert to authenticated
  with check (
    bucket_id = 'member-files' and name ~ '^messages/[0-9a-f-]{36}/[0-9a-f-]{36}\.jpg$'
    and public.is_leader_or_admin()
  );

drop policy if exists "Leaders delete message photos" on storage.objects;
create policy "Leaders delete message photos"
  on storage.objects for delete to authenticated
  using (
    bucket_id = 'member-files' and (storage.foldername(name))[1] = 'messages'
    and public.is_leader_or_admin()
  );

notify pgrst, 'reload schema';
