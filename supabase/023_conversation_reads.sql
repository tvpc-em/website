-- ============================================================================
-- Migration 023: read and unread for each conversation
--
-- The app now shows messages as conversations, like the iPhone's Messages. Reading one
-- conversation must not mark the others as read, so each gets its own reading place.
-- What members have already read (migration 022) still counts as read.
--
-- WHO CAN DO WHAT
--   Approved members ... see and move forward their own reading places. Nobody sees anyone else's
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Run 022_unread_badge.sql first. Safe to run more than once.
-- (If 022 is ever run again, run this again after it: they define the same function.)
--
-- Adds one table and two functions, and updates the unread count from 022.
-- ============================================================================

-- The name of a conversation: "everyone", or its groups' ids in order.
create or replace function public.message_audience(p_to_everyone boolean, p_group_ids uuid[])
returns text
language sql
immutable
set search_path = public
as $$
  select case when p_to_everyone then 'everyone'
    else (select string_agg(g::text, ',' order by g) from unnest(p_group_ids) as g) end;
$$;

create table if not exists public.conversation_reads (
  user_id uuid not null references public.profiles(id) on delete cascade,
  audience text not null,
  seen_up_to timestamptz not null,
  primary key (user_id, audience)
);
alter table public.conversation_reads enable row level security;
revoke all on public.conversation_reads from anon, authenticated;
grant select on public.conversation_reads to authenticated;
drop policy if exists "Members see their own reading places" on public.conversation_reads;
create policy "Members see their own reading places"
  on public.conversation_reads for select to authenticated
  using (user_id = auth.uid());

-- The member has read this message and everything before it in the same conversation.
create or replace function public.mark_conversation_seen(p_message uuid)
returns void
language sql
security definer
set search_path = public
as $$
  insert into conversation_reads (user_id, audience, seen_up_to)
  select auth.uid(), message_audience(m.to_everyone, m.group_ids), m.created_at from messages m
   where m.id = p_message and is_approved()
     and (m.sender_id = auth.uid() or is_message_for_me(m.to_everyone, m.group_ids))
  on conflict (user_id, audience) do update
    set seen_up_to = greatest(conversation_reads.seen_up_to, excluded.seen_up_to);
$$;
revoke all on function public.mark_conversation_seen(uuid) from public, anon;
grant execute on function public.mark_conversation_seen(uuid) to authenticated;

-- As in 022, without messages read in their own conversation.
create or replace function public.unread_message_count(p_user uuid)
returns integer
language sql
stable
security definer
set search_path = public
as $$
  select least(count(*), 200)::integer
    from messages m join profiles p on p.id = p_user
   where m.sender_id is distinct from p_user
     and m.created_at > coalesce((select seen_up_to from message_reads where user_id = p_user), '-infinity')
     and not exists (
       select 1 from conversation_reads r
        where r.user_id = p_user and r.audience = message_audience(m.to_everyone, m.group_ids)
          and r.seen_up_to >= m.created_at)
     and not exists (select 1 from hidden_senders h where h.user_id = p_user and h.sender_id = m.sender_id)
     and (m.to_everyone or p.role in ('leader', 'admin') or exists (
       select 1 from group_members gm join groups g on g.id = gm.group_id
        where gm.user_id = p_user and (g.id = any(m.group_ids) or g.parent_id = any(m.group_ids))));
$$;
revoke all on function public.unread_message_count(uuid) from public, anon, authenticated;

notify pgrst, 'reload schema';
