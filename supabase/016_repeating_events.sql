-- ============================================================================
-- Migration 016: repeating events
--
-- Each date of a repeating event is an ordinary row in church_events, so the calendar,
-- answers (RSVPs) and task lists work for every date on its own. This column marks the
-- rows that were added together, so the iPhone app can change or delete "this and later".
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Safe to run more than once.
--
-- Adds one column and one index. No access rule or existing event is changed.
-- ============================================================================

alter table public.church_events
  add column if not exists series_id uuid;
create index if not exists idx_church_events_series
  on public.church_events(series_id, starts_at) where series_id is not null;

notify pgrst, 'reload schema';
