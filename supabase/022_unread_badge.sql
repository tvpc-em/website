-- ============================================================================
-- Migration 022: the red number on the app's icon
--
-- Remembers up to which message each member has read, so a phone alert can also carry
-- how many messages are unread. Before, only the phone knew that.
--
-- WHO CAN DO WHAT
--   Approved members ... see and move forward their own reading place. Nobody sees anyone else's
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Run 021_phone_alerts.sql first. Safe to run more than once.
-- (If 021 is ever run again, run this again after it: they define the same function.)
--
-- Adds one table and two functions, and updates one function from 021. The send-alert
-- function already in use keeps working before and after.
-- ============================================================================

create table if not exists public.message_reads (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  seen_up_to timestamptz not null
);
alter table public.message_reads enable row level security;
revoke all on public.message_reads from anon, authenticated;
grant select on public.message_reads to authenticated;
drop policy if exists "Members see their own reading place" on public.message_reads;
create policy "Members see their own reading place"
  on public.message_reads for select to authenticated
  using (user_id = auth.uid());

-- The member has read this message and everything before it. Takes the message rather than a
-- time, because a time sent by a phone is less exact than the one kept here.
create or replace function public.mark_messages_seen(p_message uuid)
returns void
language sql
security definer
set search_path = public
as $$
  insert into message_reads (user_id, seen_up_to)
  select auth.uid(), m.created_at from messages m
   where m.id = p_message and is_approved()
     and (m.sender_id = auth.uid() or is_message_for_me(m.to_everyone, m.group_ids))
  on conflict (user_id) do update set seen_up_to = greatest(message_reads.seen_up_to, excluded.seen_up_to);
$$;
revoke all on function public.mark_messages_seen(uuid) from public, anon;
grant execute on function public.mark_messages_seen(uuid) to authenticated;

-- The same count the app shows: leaders can read every message, so all of them count.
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
     and not exists (select 1 from hidden_senders h where h.user_id = p_user and h.sender_id = m.sender_id)
     and (m.to_everyone or p.role in ('leader', 'admin') or exists (
       select 1 from group_members gm join groups g on g.id = gm.group_id
        where gm.user_id = p_user and (g.id = any(m.group_ids) or g.parent_id = any(m.group_ids))));
$$;
revoke all on function public.unread_message_count(uuid) from public, anon, authenticated;

-- As in 021, with "badges": the unread count for each phone.
create or replace function public.claim_message_alert(p_message uuid, p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  m messages;
  phones jsonb;
begin
  update messages set alerted_at = now()
   where id = p_message and sender_id = p_user and alerted_at is null and created_at > now() - interval '1 hour'
     and exists (select 1 from profiles where id = p_user and status = 'approved')
  returning * into m;
  if not found then return null; end if;

  select jsonb_object_agg(d.token, r.unread) into phones
    from (
      select p.id, unread_message_count(p.id) as unread from profiles p
       where p.status = 'approved' and p.id <> p_user
         and exists (select 1 from device_tokens where user_id = p.id)
         and not exists (select 1 from hidden_senders h where h.user_id = p.id and h.sender_id = p_user)
         and (m.to_everyone or exists (
           select 1 from group_members gm join groups g on g.id = gm.group_id
            where gm.user_id = p.id and (g.id = any(m.group_ids) or g.parent_id = any(m.group_ids))))
    ) r join device_tokens d on d.user_id = r.id;
  phones := coalesce(phones, '{}'::jsonb);

  return jsonb_build_object(
    'sender', m.sender_name, 'title', m.title, 'body', left(m.body, 300), 'photos', cardinality(m.photo_ids),
    'tokens', coalesce((select jsonb_agg(t) from jsonb_object_keys(phones) as t), '[]'::jsonb),
    'badges', phones
  );
end;
$$;
revoke all on function public.claim_message_alert(uuid, uuid) from public, anon, authenticated;
grant execute on function public.claim_message_alert(uuid, uuid) to service_role;

notify pgrst, 'reload schema';
