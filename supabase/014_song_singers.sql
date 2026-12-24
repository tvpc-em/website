-- ============================================================================
-- Migration 014: who sings each song on a Sunday
--
-- Adds a singer, chosen from the worship team list, to each song of a Sunday. All
-- approved members can see the name, as they already can for the people on stage.
-- Used by the iPhone app's Worship page and by praise.html on the website.
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Run 009_praise_team.sql first. Safe to run more than once.
-- (If 009 is ever run again, run this again after it: both define the two functions below.)
--
-- Adds two columns and updates two functions from 009. No access rule is changed.
-- ============================================================================

alter table public.praise_set_songs
  add column if not exists singer_id uuid references public.praise_members(id) on delete set null,
  -- Kept when someone is removed from the team list, so past Sundays still say who sang.
  add column if not exists singer_name text not null default '' check (char_length(singer_name) <= 100);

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
    update praise_set_songs set singer_name = new.full_name where singer_id = new.id;
  else
    update praise_set_songs set song_title = new.title where song_id = new.id;
  end if;
  return null;
end;
$$;

-- As in 009, with two more values for each song:
--   p_songs: [{"song_id", "song_title", "song_key", "singer_id": uuid or null, "singer_name": text}, ...]
-- An older copy of the app does not send a singer: then the one already saved for that song is kept.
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

  select coalesce(jsonb_object_agg(song_title, jsonb_build_object('singer_id', singer_id, 'singer_name', singer_name)), '{}')
    into saved
    from praise_set_songs where service_date = p_date and singer_name <> '';

  delete from praise_lineup where service_date = p_date;
  delete from praise_set_songs where service_date = p_date;

  insert into praise_lineup (service_date, member_id, member_name, part, sort_order)
  select p_date, m.id, coalesce(m.full_name, btrim(e.item ->> 'member_name'), ''),
         btrim(coalesce(e.item ->> 'part', '')), e.position::integer
    from jsonb_array_elements(p_people) with ordinality as e(item, position)
    left join praise_members m on m.id = nullif(e.item ->> 'member_id', '')::uuid;

  insert into praise_set_songs (service_date, song_id, song_title, song_key, singer_id, singer_name, sort_order)
  select p_date, s.id, t.title, btrim(coalesce(e.item ->> 'song_key', '')),
         m.id, coalesce(m.full_name, btrim(g.singer ->> 'singer_name'), ''), e.position::integer
    from jsonb_array_elements(p_songs) with ordinality as e(item, position)
    left join praise_songs s on s.id = nullif(e.item ->> 'song_id', '')::uuid
    cross join lateral (select coalesce(s.title, btrim(e.item ->> 'song_title'), '') as title) t
    cross join lateral (select case when e.item ? 'singer_id' then e.item else saved -> t.title end as singer) g
    left join praise_members m on m.id = nullif(g.singer ->> 'singer_id', '')::uuid;
end;
$$;

notify pgrst, 'reload schema';
