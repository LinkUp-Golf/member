-- Which community calendar event an old booking was moved onto (the Aviara CSV
-- import, src/lib/events/import.ts). Set when the booking's players are signed
-- up to the event; the booking row stays as history.
--
-- Anything that still reads bookings for rounds ahead (reminders, the
-- slot-release email, the tee sheet) skips a row with event_id set, so a moved
-- round is never counted twice.

alter table bookings
  add column if not exists event_id uuid references events(id) on delete set null;

create index if not exists bookings_event_idx on bookings (event_id) where event_id is not null;
