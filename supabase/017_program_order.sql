-- ============================================================================
-- Migration 017: the order of the Sunday program, and extra parts
--
-- One list for each Sunday, in program order. A regular part is {"id": "praise"}, and one
-- added for a special week is {"id": "custom-...", "title": "Baptism", "leader": "Pastor John"}.
-- An empty list means the usual order. Set in the iPhone app's Program page.
--
-- WHO CAN DO WHAT: as for the rest of a Sunday. Approved members see it; Leaders and
-- Pastors change it.
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Run 015_sunday_program.sql first. Safe to run more than once.
--
-- Adds one column. No access rule is changed.
-- ============================================================================

alter table public.sunday_plans
  add column if not exists program_items jsonb not null default '[]'::jsonb
    check (jsonb_typeof(program_items) = 'array' and pg_column_size(program_items) <= 20000);

notify pgrst, 'reload schema';
