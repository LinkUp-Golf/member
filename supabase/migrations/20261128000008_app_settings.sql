-- App-wide switches an admin flips from a screen, without a redeploy.
--
-- First one: community_calendar_live (src/lib/calendar/live.ts). Off until
-- Greg has imported Aviara's bookings on production; on, members' Book tab
-- opens the community calendar, Book's tee-time screens send them there
-- (My bookings stays), and POST /api/bookings/create refuses new bookings.

create table if not exists app_settings (
  key        text primary key,
  value      jsonb not null,
  updated_at timestamptz not null default now(),
  updated_by uuid references members(id) on delete set null
);

-- Read and written only through the service role.
alter table app_settings enable row level security;

insert into app_settings (key, value)
values ('community_calendar_live', 'false'::jsonb)
on conflict (key) do nothing;
