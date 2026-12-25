-- ============================================================================
-- Migration 019: messages in the iPhone app
--
-- WHO CAN DO WHAT
--   Leaders, Pastors ... send to everyone or to any groups, read every message, delete
--                        any message, and see which ones members have reported
--   Approved members ... send to one group they are in, read messages to everyone and to
--                        their groups, delete their own, and report a message
--   Visitors, pending .. nothing
-- Nobody can write to one person. A message cannot be changed after it is sent.
-- A message to a ministry also reaches the groups inside it.
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Run 018_event_groups.sql first. Safe to run more than once.
--
-- Adds two tables, two functions, one trigger and their rules. Nothing existing is changed.
-- ============================================================================

create table if not exists public.messages (
  id uuid primary key default gen_random_uuid(),
  sender_id uuid references public.profiles(id) on delete set null,
  sender_name text not null default '',
  to_everyone boolean not null default false,
  group_ids uuid[] not null default '{}',
  title text not null default '' check (char_length(title) <= 120),
  body text not null check (char_length(btrim(body)) between 1 and 4000),
  created_at timestamptz not null default now(),
  constraint messages_audience_check check (
    case when to_everyone then cardinality(group_ids) = 0 else cardinality(group_ids) between 1 and 50 end
  )
);
create index if not exists idx_messages_created_at on public.messages(created_at desc);
create index if not exists idx_messages_sender on public.messages(sender_id, created_at desc);

create table if not exists public.message_reports (
  message_id uuid not null references public.messages(id) on delete cascade,
  reporter_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (message_id, reporter_id)
);

-- The sender and time come from the database, so nobody can write in someone else's name.
create or replace function public.stamp_message()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  new.sender_id := auth.uid();
  new.created_at := now();
  select coalesce(nullif(btrim(full_name), ''), split_part(email, '@', 1))
    into new.sender_name from profiles where id = auth.uid();
  new.sender_name := coalesce(new.sender_name, '');
  if not is_leader_or_admin() and (
    select count(*) from messages where sender_id = auth.uid() and created_at > now() - interval '1 hour'
  ) >= 30 then
    raise exception 'You have sent many messages in the last hour. Please try again later.' using errcode = '23514';
  end if;
  return new;
end;
$$;
revoke all on function public.stamp_message() from public, anon, authenticated;

drop trigger if exists trg_messages_stamp on public.messages;
create trigger trg_messages_stamp
  before insert on public.messages
  for each row execute function public.stamp_message();

-- Looks past the rules on groups and members, to answer only for the person asking.
create or replace function public.is_message_for_me(p_to_everyone boolean, p_group_ids uuid[])
returns boolean
language sql
stable
security definer
set search_path = public
as $$
  select public.is_leader_or_admin() or (
    public.is_approved() and (p_to_everyone or exists (
      select 1 from group_members m join groups g on g.id = m.group_id
       where m.user_id = auth.uid() and (g.id = any(p_group_ids) or g.parent_id = any(p_group_ids))
    ))
  );
$$;
revoke all on function public.is_message_for_me(boolean, uuid[]) from public, anon;
grant execute on function public.is_message_for_me(boolean, uuid[]) to authenticated;

alter table public.messages enable row level security;
alter table public.message_reports enable row level security;

drop policy if exists "Members read messages sent to them" on public.messages;
create policy "Members read messages sent to them"
  on public.messages for select to authenticated
  using (public.is_message_for_me(to_everyone, group_ids) or (sender_id = auth.uid() and public.is_approved()));

drop policy if exists "Leaders write to all, members to their group" on public.messages;
create policy "Leaders write to all, members to their group"
  on public.messages for insert to authenticated
  with check (
    public.is_leader_or_admin()
    or (public.is_approved() and not to_everyone and cardinality(group_ids) = 1 and public.is_in_group(group_ids[1]))
  );

drop policy if exists "Leaders delete messages, members their own" on public.messages;
create policy "Leaders delete messages, members their own"
  on public.messages for delete to authenticated
  using (public.is_leader_or_admin() or (sender_id = auth.uid() and public.is_approved()));

drop policy if exists "Leaders see reports, members their own" on public.message_reports;
create policy "Leaders see reports, members their own"
  on public.message_reports for select to authenticated
  using (public.is_leader_or_admin() or reporter_id = auth.uid());

-- The message is looked up under the reader's own rules, so only one they can see can be reported.
drop policy if exists "Members report messages they can read" on public.message_reports;
create policy "Members report messages they can read"
  on public.message_reports for insert to authenticated
  with check (
    reporter_id = auth.uid() and public.is_approved()
    and exists (select 1 from public.messages m where m.id = message_id)
  );

drop policy if exists "Leaders clear reports" on public.message_reports;
create policy "Leaders clear reports"
  on public.message_reports for delete to authenticated
  using (public.is_leader_or_admin());

revoke all on public.messages, public.message_reports from anon, authenticated;
grant select, insert, delete on public.messages, public.message_reports to authenticated;

notify pgrst, 'reload schema';
