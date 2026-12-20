-- Extra guests on a calendar event wait for approval (Greg, 2026-12-20).
--
-- How many guests a member may bring depends on the event and its community
-- (src/lib/events/guests.ts). Anyone past that is a request: the guest's slot
-- is held, and the event's host or an admin approves or declines them.
-- guests_requested is how many of a sign-up's guests are still waiting: the
-- last ones in guest_names. They're counted in `guests`, so the locking
-- functions (20261128000005) need no change.
--
-- Additive: existing rows read 0 (every guest already approved).

alter table event_registrations
  add column if not exists guests_requested integer not null default 0 check (guests_requested >= 0);

comment on column event_registrations.guests_requested is
  'How many of this sign-up''s guests (the last in guest_names) await the host''s or an admin''s approval.';
