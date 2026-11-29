-- Community calendar events (Release 2 of the community calendar, agreed with
-- Greg 2026-11-28). Members join events posted on their community's calendar;
-- they never start a round of their own.
--
-- An event: one venue, one date, a posted tee time, one or more foursomes, its
-- own price (entered each time; mornings can cost more), and the host who
-- takes its first slot (none at a public course). "Confirmed with course" turns
-- it from grey (tentative, still bookable) to blue; the actual tee time is
-- entered then and may differ from the posted one.
--
-- Rules: src/lib/events/rules.ts (capacity, joining, guests, waitlist,
-- cancelling, what changed). Repeating series: src/lib/events/series.ts.
--
-- New tables rather than hosted_events: hosted rounds are owned by one host
-- and carry an approval queue and proof-photo credits, and have no foursomes,
-- course confirmation or waitlist. The price here is what members pay at the
-- club, shown as entered, with no markup. Existing bookings and hosted rounds are untouched and play out.
--
-- Additive only. Nothing reads these tables yet.

-- ---- Venue settings ------------------------------------------------------------
alter table courses
  -- How far ahead members may join an event here. Aviara: 60.
  add column if not exists booking_window_days integer not null default 60,
  -- How many days before an event still not confirmed with the course its host
  -- is warned. Host venues 6; the Captain venue (Aviara) 30.
  add column if not exists unconfirmed_warning_days integer not null default 6;

alter table courses drop constraint if exists courses_booking_window_days_check;
alter table courses add constraint courses_booking_window_days_check
  check (booking_window_days between 1 and 730);
alter table courses drop constraint if exists courses_unconfirmed_warning_days_check;
alter table courses add constraint courses_unconfirmed_warning_days_check
  check (unconfirmed_warning_days between 0 and 365);

update courses c
set unconfirmed_warning_days = 30
from communities m
where m.captain_venue_id = c.id;

-- ---- Repeating series ---------------------------------------------------------
-- What the series tool was asked for, kept so the events it made can be traced
-- back and a later range added the same way. Each generated event is a row of
-- its own and is edited on its own.
create table if not exists event_series (
  id              uuid primary key default gen_random_uuid(),
  course_id       uuid not null references courses(id) on delete cascade,
  start_date      date not null,
  end_date        date not null,
  -- ISO weekdays to include, 1 = Monday … 7 = Sunday.
  weekdays        smallint[] not null default '{1,2,3,4,5,6,7}',
  tee_time        time not null,
  foursomes       integer not null default 1 check (foursomes between 1 and 20),
  price           numeric(10,2),
  host_member_id  uuid references members(id) on delete set null,
  confirmed_until date,
  created_by      uuid references members(id) on delete set null,
  created_at      timestamptz not null default now(),
  check (end_date >= start_date)
);

alter table event_series enable row level security;

-- ---- Events -------------------------------------------------------------------
create table if not exists events (
  id                     uuid primary key default gen_random_uuid(),
  course_id              uuid not null references courses(id) on delete restrict,
  event_date             date not null,
  -- As posted on the calendar.
  tee_time               time not null,
  -- The club's actual tee time, entered on confirmation; null = as posted.
  actual_tee_time        time,
  foursomes              integer not null default 1 check (foursomes between 1 and 20),
  -- Per member, paid at the club. Null = not stated.
  price                  numeric(10,2) check (price is null or price >= 0),
  -- Takes the event's first slot. Null at a venue with no host (public course).
  host_member_id         uuid references members(id) on delete set null,
  confirmed_with_course  boolean not null default false,
  confirmed_at           timestamptz,
  confirmed_by           uuid references members(id) on delete set null,
  status                 text not null default 'scheduled'
                         check (status in ('scheduled', 'cancelled', 'completed')),
  cancelled_reason       text,
  -- When the date, time, price, venue or host last changed. A member who joined
  -- before it may cancel free (src/lib/events/rules.ts).
  changed_at             timestamptz,
  series_id              uuid references event_series(id) on delete set null,
  notes                  text,
  unconfirmed_warning_sent boolean not null default false,
  created_by             uuid references members(id) on delete set null,
  created_at             timestamptz not null default now(),
  updated_at             timestamptz not null default now()
);

create index if not exists events_course_date_idx on events (course_id, event_date);
create index if not exists events_date_idx on events (event_date) where status = 'scheduled';

drop trigger if exists events_updated_at on events;
create trigger events_updated_at
  before update on events
  for each row execute function update_updated_at();

alter table events enable row level security;

-- Every signed-in member reads the calendar. Writes go through service-role
-- routes that apply src/lib/communities/permissions.ts.
drop policy if exists "Read events" on events;
create policy "Read events"
  on events for select
  using (auth.uid() is not null);

-- ---- Sign-ups -------------------------------------------------------------------
create table if not exists event_registrations (
  id            uuid primary key default gen_random_uuid(),
  event_id      uuid not null references events(id) on delete cascade,
  member_id     uuid not null references members(id) on delete cascade,
  -- Non-member guests this member brings. Only events with 2+ foursomes.
  guests        integer not null default 0 check (guests >= 0),
  guest_names   text[] not null default '{}',
  status        text not null default 'joined'
                check (status in ('joined', 'waitlisted', 'cancelled')),
  joined_at     timestamptz not null default now(),
  cancelled_at  timestamptz,
  cancelled_by  uuid references members(id) on delete set null,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now()
);

-- One live sign-up per member per event; a cancelled one may be followed by another.
create unique index if not exists event_registrations_live_idx
  on event_registrations (event_id, member_id)
  where status <> 'cancelled';
create index if not exists event_registrations_member_idx on event_registrations (member_id);

drop trigger if exists event_registrations_updated_at on event_registrations;
create trigger event_registrations_updated_at
  before update on event_registrations
  for each row execute function update_updated_at();

alter table event_registrations enable row level security;

-- Who's playing is public to members (the calendar shows it and can be
-- searched by name); writes go through service-role routes.
drop policy if exists "Read event registrations" on event_registrations;
create policy "Read event registrations"
  on event_registrations for select
  using (auth.uid() is not null);
