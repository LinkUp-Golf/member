-- Late requests on the community calendar (Greg, 2026-11-29).
--
-- Members may now join an event from today up to the venue's booking window
-- (the 3-day "closed unless someone joined" rule is gone). A slot taken less
-- than 72 hours before the tee time is a request: the 72-hour email has
-- already told the club how many players to hold, so Greg checks with the
-- club (and his own plans) and then confirms or declines it on
-- Admin -> Calendar -> Edit -> Players. Until then the slot is held and the
-- member is told it's tentative.
--
-- Additive: existing rows read false (an ordinary sign-up). Rules in
-- src/lib/events/rules.ts (isLateRequest).

alter table event_registrations
  add column if not exists awaiting_confirmation boolean not null default false;

comment on column event_registrations.awaiting_confirmation is
  'Joined less than 72 hours before the tee time; held until an admin confirms or declines it.';
