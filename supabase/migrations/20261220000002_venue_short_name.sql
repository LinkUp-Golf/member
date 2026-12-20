-- A venue's short name, for the calendar's month squares (Greg, 2026-12-20),
-- where a full name such as "Park Hyatt Aviara Golf Club" is cut off.
--
-- Null means automatic: the app shortens the name itself
-- (src/lib/venues/short-name.ts). Set on Admin → Courses only where that
-- reads wrong.

alter table courses add column if not exists short_name text;

comment on column courses.short_name is
  'Short name for the calendar''s month squares. Null = shortened from name by the app.';
