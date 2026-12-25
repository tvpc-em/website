-- ============================================================================
-- Migration 021: phone alerts (push notifications) for the iPhone app
--
-- WHO CAN DO WHAT
--   Approved members ... register their own phone, and hide a member so that person's
--                        messages neither show nor alert them (before, kept on the phone only)
--   The send-alert Edge Function ... the only one that can see phones' addresses
-- Nobody can look up anyone's phone, not even leaders.
--
-- Who gets an alert
--   A message .......... the people it was sent to, except the sender and those who hid the sender.
--                        Each message alerts once
--   An event ........... only when a leader asks for it. The event's groups and everyone who answered
--                        Going or Maybe, or all members when it has no groups. Never those who can't go
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Run 020_message_photos.sql first. Safe to run more than once.
--
-- Additive only: two tables, one column and five functions. No existing rule is changed.
-- ============================================================================

create table if not exists public.device_tokens (
  token text primary key check (token ~ '^[0-9a-f]{64,200}$'),
  user_id uuid not null references public.profiles(id) on delete cascade,
  updated_at timestamptz not null default now()
);
create index if not exists idx_device_tokens_user on public.device_tokens(user_id);
alter table public.device_tokens enable row level security;
-- No rules on purpose: only the functions below reach this table.
revoke all on public.device_tokens from anon, authenticated;

create table if not exists public.hidden_senders (
  user_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  primary key (user_id, sender_id)
);
alter table public.hidden_senders enable row level security;
revoke all on public.hidden_senders from anon, authenticated;
grant select, insert, delete on public.hidden_senders to authenticated;
drop policy if exists "Members manage who they hide" on public.hidden_senders;
create policy "Members manage who they hide"
  on public.hidden_senders for all to authenticated
  using (user_id = auth.uid() and public.is_approved())
  with check (user_id = auth.uid() and public.is_approved());

-- When the message's alert was sent.
alter table public.messages add column if not exists alerted_at timestamptz;

-- A phone belongs to whoever signed in on it last.
create or replace function public.register_device(p_token text)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if not is_approved() then
    raise exception 'Only approved members can turn on alerts.' using errcode = '42501';
  end if;
  insert into device_tokens (token, user_id) values (lower(p_token), auth.uid())
  on conflict (token) do update set user_id = excluded.user_id, updated_at = now();
end;
$$;

create or replace function public.unregister_device(p_token text)
returns void
language sql
security definer
set search_path = public
as $$
  delete from device_tokens where token = lower(p_token) and user_id = auth.uid();
$$;

-- What to send for a message, and to which phones. Empty when it was already sent, is not
-- this person's message, or is more than an hour old.
create or replace function public.claim_message_alert(p_message uuid, p_user uuid)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  m messages;
begin
  update messages set alerted_at = now()
   where id = p_message and sender_id = p_user and alerted_at is null and created_at > now() - interval '1 hour'
     and exists (select 1 from profiles where id = p_user and status = 'approved')
  returning * into m;
  if not found then return null; end if;
  return jsonb_build_object(
    'sender', m.sender_name, 'title', m.title, 'body', left(m.body, 300), 'photos', cardinality(m.photo_ids),
    'tokens', coalesce((
      select jsonb_agg(d.token) from device_tokens d join profiles p on p.id = d.user_id
       where p.status = 'approved' and p.id <> p_user
         and not exists (select 1 from hidden_senders h where h.user_id = p.id and h.sender_id = p_user)
         and (m.to_everyone or exists (
           select 1 from group_members gm join groups g on g.id = gm.group_id
            where gm.user_id = p.id and (g.id = any(m.group_ids) or g.parent_id = any(m.group_ids))))
    ), '[]'::jsonb)
  );
end;
$$;

-- The same for an event. Empty unless this person is a leader.
create or replace function public.event_alert(p_event uuid, p_user uuid)
returns jsonb
language sql
stable
security definer
set search_path = public
as $$
  select jsonb_build_object(
    'title', e.title, 'starts_at', e.starts_at, 'all_day', e.all_day, 'place', e.location_name,
    'tokens', coalesce((
      select jsonb_agg(d.token) from device_tokens d join profiles p on p.id = d.user_id
       where p.status = 'approved' and p.id <> p_user
         and not exists (
           select 1 from event_rsvps r where r.event_id = e.id and r.member_id = p.id and r.status = 'declined')
         and (cardinality(e.group_ids) = 0
           or exists (
             select 1 from event_rsvps r where r.event_id = e.id and r.member_id = p.id and r.status in ('going', 'maybe'))
           or exists (
             select 1 from group_members gm join groups g on g.id = gm.group_id
              where gm.user_id = p.id and (g.id = any(e.group_ids) or g.parent_id = any(e.group_ids))))
    ), '[]'::jsonb)
  )
  from church_events e
  where e.id = p_event
    and exists (select 1 from profiles where id = p_user and status = 'approved' and role in ('leader', 'admin'));
$$;

-- Phones that no longer have the app.
create or replace function public.forget_devices(p_tokens text[])
returns void
language sql
security definer
set search_path = public
as $$
  delete from device_tokens where token = any(p_tokens);
$$;

revoke all on function public.register_device(text), public.unregister_device(text) from public, anon;
grant execute on function public.register_device(text), public.unregister_device(text) to authenticated;
revoke all on function public.claim_message_alert(uuid, uuid), public.event_alert(uuid, uuid),
  public.forget_devices(text[]) from public, anon, authenticated;
grant execute on function public.claim_message_alert(uuid, uuid), public.event_alert(uuid, uuid),
  public.forget_devices(text[]) to service_role;

notify pgrst, 'reload schema';
