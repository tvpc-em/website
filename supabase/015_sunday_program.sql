-- ============================================================================
-- Migration 015: the Sunday program
--
-- What the iPhone app's Program page needs that was not recorded yet: who leads the
-- congregation prayer, the announcements and the benediction, and whether a song is
-- for praise, the tithe or the closing. Everything else on the program (sermon title,
-- verses, preacher, songs) is already there.
--
-- WHO CAN DO WHAT: as for the rest of a Sunday. Approved members see it. Leaders and
-- Pastors change the names; they and worship team editors change the songs.
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Run 014_song_singers.sql first. Safe to run more than once.
-- (If 009 or 014 is ever run again, run this again after it: they define the same function.)
--
-- Adds four columns and updates one function from 014. No access rule is changed.
-- ============================================================================

alter table public.sunday_plans
  add column if not exists prayer_by text not null default '' check (char_length(prayer_by) <= 120),
  add column if not exists announcements_by text not null default '' check (char_length(announcements_by) <= 120),
  -- Empty means the preacher.
  add column if not exists benediction_by text not null default '' check (char_length(benediction_by) <= 120);

alter table public.praise_set_songs
  add column if not exists program_part text not null default 'praise'
    check (program_part in ('praise', 'tithe', 'closing'));

-- As in 014, with one more value for each song:
--   p_songs: [{"song_id", "song_title", "song_key", "singer_id", "singer_name",
--             "program_part": "praise", "tithe" or "closing"}, ...]
-- The website and older copies of the app do not send everything: then what is already saved for that song is kept.
create or replace function public.save_praise_sunday(p_date date, p_people jsonb, p_songs jsonb)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  saved jsonb;
begin
  if not can_edit_praise() then
    raise exception 'Only leaders and praise team editors can change this.' using errcode = '42501';
  end if;
  if jsonb_array_length(p_people) > 60 or jsonb_array_length(p_songs) > 60 then
    raise exception 'That is too many for one Sunday.';
  end if;
  perform pg_advisory_xact_lock(hashtext('praise-sunday'), p_date - date '2000-01-01');

  select coalesce(jsonb_object_agg(song_title, jsonb_build_object(
           'singer_id', singer_id, 'singer_name', singer_name, 'program_part', program_part)), '{}')
    into saved
    from praise_set_songs where service_date = p_date;

  delete from praise_lineup where service_date = p_date;
  delete from praise_set_songs where service_date = p_date;

  insert into praise_lineup (service_date, member_id, member_name, part, sort_order)
  select p_date, m.id, coalesce(m.full_name, btrim(e.item ->> 'member_name'), ''),
         btrim(coalesce(e.item ->> 'part', '')), e.position::integer
    from jsonb_array_elements(p_people) with ordinality as e(item, position)
    left join praise_members m on m.id = nullif(e.item ->> 'member_id', '')::uuid;

  insert into praise_set_songs (service_date, song_id, song_title, song_key, singer_id, singer_name, program_part, sort_order)
  select p_date, s.id, t.title, btrim(coalesce(e.item ->> 'song_key', '')),
         m.id, coalesce(m.full_name, btrim(g.singer ->> 'singer_name'), ''),
         coalesce(nullif(e.item ->> 'program_part', ''), saved -> t.title ->> 'program_part', 'praise'), e.position::integer
    from jsonb_array_elements(p_songs) with ordinality as e(item, position)
    left join praise_songs s on s.id = nullif(e.item ->> 'song_id', '')::uuid
    cross join lateral (select coalesce(s.title, btrim(e.item ->> 'song_title'), '') as title) t
    cross join lateral (select case when e.item ? 'singer_id' then e.item else saved -> t.title end as singer) g
    left join praise_members m on m.id = nullif(g.singer ->> 'singer_id', '')::uuid;
end;
$$;

notify pgrst, 'reload schema';
