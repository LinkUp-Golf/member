-- Your Host Profile (Greg, 2026-12-22): what a host writes for the member page
-- that introduces the hosts (/meet-the-hosts). Their name, title, business and
-- LinkedIn stay on members / member_profiles; these are the parts that belong
-- to hosting.
--
--   club_*       the host's club as they describe it. Two-way with three GHL
--                contact fields (Host Club, Host Club Website, Host Club Town).
--                It isn't courses.name/city: editing it must not rename a
--                venue for the calendar.
--   club_in_ghl  false until these club details have been written to GHL.
--   message      the host's message to members. App only.
--
-- Additive. RLS on and no policies: read and written only by the service role,
-- behind withHostAuth (the host's own) and withAuth (GET /api/hosts).

create table if not exists public.host_profiles (
  member_id    uuid primary key references public.members(id) on delete cascade,
  club_name    text,
  club_website text,
  club_town    text,
  club_in_ghl  boolean not null default false,
  message      text,
  updated_at   timestamptz not null default now()
);

alter table public.host_profiles enable row level security;
