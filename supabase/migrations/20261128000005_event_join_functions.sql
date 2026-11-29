-- Joining an event, claiming a waitlist slot, and cancelling, done atomically
-- so two members can't both take the last slot. Release 2 of the community
-- calendar.
--
-- The rules that need no lock (booking window, join-only window, guests only
-- with 2+ foursomes, the venue's guest limit, the host can't join their own
-- event) are checked first in src/lib/events/rules.ts (joinDecision). These
-- functions hold the event row locked while they count, which is the one thing
-- the app can't do safely on its own. Slots taken = the host's (if any) + each
-- joined member + their guests, the same as takenSlots in rules.ts.
--
-- Errors are raised as 'CODE' strings the server maps to messages:
--   EVENT_NOT_FOUND, NOT_SCHEDULED, ALREADY_JOINED, NOT_WAITLISTED, SLOT_TAKEN,
--   NOT_JOINED

create or replace function event_taken_slots(p_event_id uuid)
returns integer
language sql
stable
as $$
  select
    (case when e.host_member_id is not null then 1 else 0 end)
    + coalesce((
        select sum(1 + r.guests)
        from event_registrations r
        where r.event_id = e.id
          and r.status = 'joined'
          and r.member_id is distinct from e.host_member_id
      ), 0)::integer
  from events e
  where e.id = p_event_id;
$$;

-- Joins, or waitlists when the member (and their guests) don't fit.
create or replace function join_event(
  p_event_id    uuid,
  p_member_id   uuid,
  p_guests      integer default 0,
  p_guest_names text[] default '{}'
)
returns event_registrations
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event  events;
  v_open   integer;
  v_status text;
  v_row    event_registrations;
begin
  select * into v_event from events where id = p_event_id for update;
  if not found then raise exception 'EVENT_NOT_FOUND' using errcode = 'P0001'; end if;
  if v_event.status <> 'scheduled' then raise exception 'NOT_SCHEDULED' using errcode = 'P0001'; end if;

  if exists (
    select 1 from event_registrations
    where event_id = p_event_id and member_id = p_member_id and status <> 'cancelled'
  ) then
    raise exception 'ALREADY_JOINED' using errcode = 'P0001';
  end if;

  v_open := v_event.foursomes * 4 - event_taken_slots(p_event_id);
  v_status := case when v_open >= 1 + greatest(p_guests, 0) then 'joined' else 'waitlisted' end;

  insert into event_registrations (event_id, member_id, guests, guest_names, status)
  values (p_event_id, p_member_id, greatest(p_guests, 0), coalesce(p_guest_names, '{}'), v_status)
  returning * into v_row;

  return v_row;
end;
$$;

-- A waitlisted member takes an open slot: first to claim wins.
create or replace function claim_event_slot(
  p_event_id  uuid,
  p_member_id uuid
)
returns event_registrations
language plpgsql
security definer
set search_path = public
as $$
declare
  v_event events;
  v_reg   event_registrations;
  v_open  integer;
begin
  select * into v_event from events where id = p_event_id for update;
  if not found then raise exception 'EVENT_NOT_FOUND' using errcode = 'P0001'; end if;
  if v_event.status <> 'scheduled' then raise exception 'NOT_SCHEDULED' using errcode = 'P0001'; end if;

  select * into v_reg from event_registrations
  where event_id = p_event_id and member_id = p_member_id and status = 'waitlisted'
  for update;
  if not found then raise exception 'NOT_WAITLISTED' using errcode = 'P0001'; end if;

  v_open := v_event.foursomes * 4 - event_taken_slots(p_event_id);
  if v_open < 1 + v_reg.guests then raise exception 'SLOT_TAKEN' using errcode = 'P0001'; end if;

  -- joined_at moves to now: they joined the event as it is today, so a change
  -- made before this moment doesn't make their cancellation free.
  update event_registrations
  set status = 'joined', joined_at = now()
  where id = v_reg.id
  returning * into v_reg;

  return v_reg;
end;
$$;

-- Cancels a sign-up (joined or waitlisted). Returns the slots open afterwards,
-- so the caller knows whether to tell the waitlist.
create or replace function cancel_event_registration(
  p_registration_id uuid,
  p_cancelled_by    uuid
)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  v_reg   event_registrations;
  v_event events;
begin
  select * into v_reg from event_registrations where id = p_registration_id;
  if not found or v_reg.status = 'cancelled' then
    raise exception 'NOT_JOINED' using errcode = 'P0001';
  end if;

  select * into v_event from events where id = v_reg.event_id for update;

  update event_registrations
  set status = 'cancelled', cancelled_at = now(), cancelled_by = p_cancelled_by
  where id = p_registration_id;

  return greatest(v_event.foursomes * 4 - event_taken_slots(v_event.id), 0);
end;
$$;

-- Only the service role calls these (routes apply the rules first).
revoke all on function join_event(uuid, uuid, integer, text[]) from public, anon, authenticated;
revoke all on function claim_event_slot(uuid, uuid) from public, anon, authenticated;
revoke all on function cancel_event_registration(uuid, uuid) from public, anon, authenticated;
revoke all on function event_taken_slots(uuid) from public, anon, authenticated;
