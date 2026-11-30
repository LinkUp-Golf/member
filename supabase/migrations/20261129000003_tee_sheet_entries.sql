-- What has been entered on the Captain venue's (Aviara's) own tee sheet, as
-- ticked off on Admin -> Tee Sheet. The to-do list is the difference between
-- this and the calendar, worked out each time (src/lib/tee-sheet/todo.ts), so
-- no change can be missed for want of something remembering to log it.
--
-- A row is one person (or the note that somebody other than the Captain is
-- hosting) with the date and tee time they were entered at. Taking them off
-- the club's sheet sets removed_at; the row stays as the record.
--
-- event_id has no foreign key on purpose: deleting an event must not delete
-- the fact that its players are still on the club's sheet.
--
-- Additive. Starts empty, so every player signed up now is listed once, to be
-- checked against the club's sheet.

create table if not exists tee_sheet_entries (
  id          uuid primary key default gen_random_uuid(),
  event_id    uuid not null,
  -- 'm:<member id>', 'g:<member id>:<guest name>' or 'host:<member id>'.
  person_key  text not null,
  name        text not null,
  event_date  date not null,
  tee_time    time not null,
  entered_at  timestamptz not null default now(),
  entered_by  uuid references members(id) on delete set null,
  removed_at  timestamptz,
  removed_by  uuid references members(id) on delete set null
);

create unique index if not exists tee_sheet_entries_live_idx
  on tee_sheet_entries (event_id, person_key)
  where removed_at is null;
create index if not exists tee_sheet_entries_date_idx
  on tee_sheet_entries (event_date)
  where removed_at is null;

-- Read and written only through the service role.
alter table tee_sheet_entries enable row level security;
