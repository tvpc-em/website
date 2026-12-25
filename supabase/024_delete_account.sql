-- ============================================================================
-- Migration 024: members can delete their own account
--
-- Apple requires this for apps where people can make an account.
--
-- WHAT IS DELETED: the sign-in, profile, phone number, groups, fellowship sign-ups, event
-- answers, prayer requests, messages they wrote, usage counts and registered phones.
-- WHAT STAYS: events, files and lists they made as a leader, and names that leaders typed
-- in plans, task lists and the worship team list.
--
-- WHO CAN DO WHAT: everyone who is signed in, only for their own account. The last
-- Pastor / Admin cannot, because nobody could approve members any more.
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Run 023_conversation_reads.sql first. Safe to run more than once.
--
-- Adds one function. Nothing existing is changed.
-- ============================================================================

-- With p_only_check, only says (as an error) whether it would be refused.
create or replace function public.delete_my_account(p_only_check boolean default false)
returns void
language plpgsql
security definer
set search_path = public
as $$
declare
  me profiles;
begin
  if auth.uid() is null then
    raise exception 'Please sign in first.' using errcode = '42501';
  end if;
  -- One at a time, so two admins cannot both leave at the same moment.
  perform pg_advisory_xact_lock(hashtext('delete-my-account'));
  select * into me from profiles where id = auth.uid();
  if me.role = 'admin' and me.status = 'approved'
     and not exists (select 1 from profiles where role = 'admin' and status = 'approved' and id <> me.id) then
    raise exception 'You are the only Pastor / Admin. Please make someone else an admin first.' using errcode = '23514';
  end if;
  if p_only_check then return; end if;

  delete from messages where sender_id = auth.uid();
  -- Otherwise the same address would be approved by itself if it signed up again.
  delete from preapproved_emails where lower(btrim(email)) = lower(btrim(me.email));
  -- The profile and everything tied to it goes with the sign-in.
  delete from auth.users where id = auth.uid();
end;
$$;
revoke all on function public.delete_my_account(boolean) from public, anon;
grant execute on function public.delete_my_account(boolean) to authenticated;

notify pgrst, 'reload schema';
