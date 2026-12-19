-- Hosts keep whole industries and lines of work out of their events
-- (Greg, 2026-12-19), beside restricting members one by one (20261206000002).
--
--   host_exclusions            one row per host: the industries they ticked
--                              and the job words they typed ("wealth").
--                              Members who match, now or later, can't see or
--                              join the host's events.
--   host_exclusion_exceptions  members a host lets in although they match.
--
-- Additive. Rules: src/lib/hosts/exclusions.ts. RLS on and no policies: read
-- and written only by the service role, behind withHostAuth / CRON_SECRET.

create table if not exists public.host_exclusions (
  host_member_id uuid primary key references public.members(id) on delete cascade,
  industries     text[] not null default '{}',
  words          text[] not null default '{}',
  updated_at     timestamptz not null default now()
);

alter table public.host_exclusions enable row level security;

create table if not exists public.host_exclusion_exceptions (
  host_member_id uuid not null references public.members(id) on delete cascade,
  member_id      uuid not null references public.members(id) on delete cascade,
  created_at     timestamptz not null default now(),
  primary key (host_member_id, member_id),
  check (host_member_id <> member_id)
);

create index if not exists host_exclusion_exceptions_member_idx on public.host_exclusion_exceptions (member_id);

alter table public.host_exclusion_exceptions enable row level security;
