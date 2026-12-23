-- ============================================================================
-- Migration 012: a task list for each event
--
-- Each task has a number, a description, the people it is assigned to (one of them
-- leads it), a due date, a status (tbd / ongoing / done) and a note about where it
-- stands. Used by the iPhone app and by event.html on the website.
--
-- WHO CAN DO WHAT
--   Visitors, people waiting for approval ... nothing
--   Approved members ........................ see the tasks
--   The people a task is assigned to ........ also change its status and note
--   Leaders, Pastors ........................ add, change and delete tasks
--
-- HOW TO APPLY: Supabase Dashboard -> SQL Editor -> New query -> paste this
-- whole file -> Run. Safe to run more than once.
--
-- Additive only: two new tables and three functions. Nothing existing is changed.
-- ============================================================================

create table if not exists public.event_tasks (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.church_events(id) on delete cascade,
  task_number integer not null,  -- set below: 1, 2, 3 ... within each event
  description text not null check (char_length(btrim(description)) between 1 and 500),
  due_date date,
  status text not null default 'tbd' check (status in ('tbd', 'ongoing', 'done')),
  note text not null default '' check (char_length(note) <= 2000),
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (event_id, task_number)
);

create table if not exists public.event_task_people (
  id uuid primary key default gen_random_uuid(),
  task_id uuid not null references public.event_tasks(id) on delete cascade,
  member_id uuid references public.profiles(id) on delete set null,  -- empty for someone without an account
  -- Also kept for members, in case the account is removed.
  person_name text not null check (char_length(btrim(person_name)) between 1 and 100),
  is_lead boolean not null default false,
  sort_order integer not null default 0,
  unique (task_id, member_id)
);
create unique index if not exists idx_event_task_people_one_lead
  on public.event_task_people(task_id) where is_lead;
create index if not exists idx_event_task_people_member on public.event_task_people(member_id);

drop trigger if exists trg_event_tasks_updated_at on public.event_tasks;
create trigger trg_event_tasks_updated_at
  before update on public.event_tasks
  for each row execute function public.set_updated_at();

-- Numbers stay with their task: deleting one does not renumber the others.
create or replace function public.number_event_task()
returns trigger
language plpgsql
set search_path = public
as $$
begin
  perform pg_advisory_xact_lock(hashtext('event-task'), hashtext(new.event_id::text));
  select coalesce(max(task_number), 0) + 1 into new.task_number
    from event_tasks where event_id = new.event_id;
  return new;
end;
$$;

drop trigger if exists trg_event_tasks_number on public.event_tasks;
create trigger trg_event_tasks_number
  before insert on public.event_tasks
  for each row execute function public.number_event_task();

-- Adds a task, or saves changes to one, together with its people. Leaders only.
-- p_people: [{"member_id": "..." or null, "person_name": "...", "is_lead": true}, ...]
create or replace function public.save_event_task(p_task jsonb, p_people jsonb)
returns void
language plpgsql
security invoker
set search_path = public
as $$
declare
  the_task uuid := (p_task ->> 'id')::uuid;
begin
  if not is_leader_or_admin() then
    raise exception 'Only leaders and pastors can change this.' using errcode = '42501';
  end if;
  if jsonb_array_length(p_people) > 30 then
    raise exception 'That is too many people for one task.';
  end if;
  if jsonb_array_length(p_people) > 0
     and (select count(*) from jsonb_array_elements(p_people) e where (e ->> 'is_lead')::boolean) <> 1 then
    raise exception 'Please choose one person to lead this task.';
  end if;

  update event_tasks
     set description = btrim(p_task ->> 'description'),
         due_date = nullif(p_task ->> 'due_date', '')::date,
         status = p_task ->> 'status',
         note = btrim(coalesce(p_task ->> 'note', ''))
   where id = the_task;
  if not found then
    insert into event_tasks (id, event_id, description, due_date, status, note)
    values (the_task, (p_task ->> 'event_id')::uuid, btrim(p_task ->> 'description'),
            nullif(p_task ->> 'due_date', '')::date, p_task ->> 'status', btrim(coalesce(p_task ->> 'note', '')));
  end if;

  delete from event_task_people where task_id = the_task;
  insert into event_task_people (task_id, member_id, person_name, is_lead, sort_order)
  select the_task, nullif(e.item ->> 'member_id', '')::uuid, btrim(coalesce(e.item ->> 'person_name', '')),
         coalesce((e.item ->> 'is_lead')::boolean, false), e.position::integer
    from jsonb_array_elements(p_people) with ordinality as e(item, position);
end;
$$;
revoke execute on function public.save_event_task(jsonb, jsonb) from public, anon;
grant execute on function public.save_event_task(jsonb, jsonb) to authenticated;

-- Lets the people a task is assigned to say how it is going, and nothing else about it.
-- Returns how many tasks changed: 0 when it is not theirs.
create or replace function public.update_event_task_progress(p_task_id uuid, p_status text, p_note text)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  changed integer;
begin
  update event_tasks
     set status = p_status, note = btrim(coalesce(p_note, ''))
   where id = p_task_id
     and is_approved()
     and (is_leader_or_admin()
          or exists (select 1 from event_task_people p where p.task_id = p_task_id and p.member_id = auth.uid()));
  get diagnostics changed = row_count;
  return changed;
end;
$$;
revoke execute on function public.update_event_task_progress(uuid, text, text) from public, anon;
grant execute on function public.update_event_task_progress(uuid, text, text) to authenticated;

alter table public.event_tasks enable row level security;
alter table public.event_task_people enable row level security;

drop policy if exists "Approved members read event tasks" on public.event_tasks;
create policy "Approved members read event tasks"
  on public.event_tasks for select to authenticated
  using (public.is_approved());

drop policy if exists "Leaders manage event tasks" on public.event_tasks;
create policy "Leaders manage event tasks"
  on public.event_tasks for all to authenticated
  using (public.is_leader_or_admin()) with check (public.is_leader_or_admin());

drop policy if exists "Approved members read event task people" on public.event_task_people;
create policy "Approved members read event task people"
  on public.event_task_people for select to authenticated
  using (public.is_approved());

drop policy if exists "Leaders manage event task people" on public.event_task_people;
create policy "Leaders manage event task people"
  on public.event_task_people for all to authenticated
  using (public.is_leader_or_admin()) with check (public.is_leader_or_admin());

revoke all on public.event_tasks, public.event_task_people from anon;
grant select, insert, update, delete on public.event_tasks, public.event_task_people to authenticated;

notify pgrst, 'reload schema';
