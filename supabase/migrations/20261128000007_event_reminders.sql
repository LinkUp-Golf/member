-- Round reminders for community calendar events: the same three as booked
-- tee times (7 days, 3 days, 8 PM the night before; src/lib/bookings/reminders.ts),
-- sent by /api/cron/booking-reminders to everyone joined and to the host.
-- One flag per reminder stops a second send.

alter table event_registrations
  add column if not exists reminder_7d_sent boolean not null default false,
  add column if not exists reminder_3d_sent boolean not null default false,
  add column if not exists reminder_evening_sent boolean not null default false;

-- The host has no sign-up row, so their flags live on the event.
alter table events
  add column if not exists host_reminder_7d_sent boolean not null default false,
  add column if not exists host_reminder_3d_sent boolean not null default false,
  add column if not exists host_reminder_evening_sent boolean not null default false;

-- A booking moved onto an event already had its reminders; the event's copy
-- shouldn't repeat the ones it got. Carry them over.
update event_registrations r
set reminder_7d_sent      = r.reminder_7d_sent or b.reminder_7d_sent,
    reminder_3d_sent      = r.reminder_3d_sent or b.reminder_3d_sent,
    reminder_evening_sent = r.reminder_evening_sent or b.reminder_evening_sent
from bookings b
where b.event_id = r.event_id
  and coalesce(b.player_member_id, b.member_id) = r.member_id;
