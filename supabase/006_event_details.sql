-- ============================================================================
-- Migration 006: extra details for church events
--
-- Adds who to contact about an event, and an "all day" flag, to the
-- church_events table that the website (events.js) and the iPhone app share.
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. It is safe to run more than once.
--
-- Additive only: four new columns with defaults. The iPhone app ignores columns
-- it does not know, and events it creates simply get the defaults. Who can read
-- and change events is unchanged (everyone reads public events; approved
-- leaders and admins manage them; see the app's migration 002).
-- ============================================================================

alter table public.church_events
  add column if not exists all_day boolean not null default false,
  add column if not exists contact_name text not null default '',
  add column if not exists contact_phone text not null default '',
  add column if not exists contact_email text not null default '';

-- Make the new columns visible to the website right away.
notify pgrst, 'reload schema';
