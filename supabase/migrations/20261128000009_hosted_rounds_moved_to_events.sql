-- Which community calendar event a hosted round was copied onto at the
-- switch-over (POST /api/calendar/manage/copy). Set when its reservations are
-- signed up to the event; the hosted round stays as history. The reminders job
-- skips a hosted round with event_id set, so nobody is reminded twice.

alter table hosted_events
  add column if not exists event_id uuid references events(id) on delete set null;

create index if not exists hosted_events_event_idx on hosted_events (event_id) where event_id is not null;
