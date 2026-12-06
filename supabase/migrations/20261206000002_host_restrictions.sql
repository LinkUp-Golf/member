-- Hosts restrict members from their events (Greg, 2026-12-05).
--
-- A host's reward is free membership and exclusivity: they decide, member by
-- member, who shouldn't see their events (a wealth manager host keeping other
-- wealth managers out). A restricted member stays a member and sees every
-- other event; nobody already signed up is removed; nobody is told.
--
--   host_member_restrictions  one row per (host, member) the host restricted.
--   host_review_notices       one row per member every host has been asked
--                             about, so the new-member email goes once.
--
-- Rules: src/lib/hosts/restrictions.ts. RLS on and no policies: read and
-- written only by the service role, behind withHostAuth / CRON_SECRET.

create table if not exists host_member_restrictions (
  host_member_id uuid not null references members(id) on delete cascade,
  member_id      uuid not null references members(id) on delete cascade,
  created_at     timestamptz not null default now(),
  primary key (host_member_id, member_id),
  check (host_member_id <> member_id)
);

create index if not exists host_member_restrictions_member_idx on host_member_restrictions (member_id);

alter table host_member_restrictions enable row level security;

create table if not exists host_review_notices (
  member_id uuid primary key references members(id) on delete cascade,
  sent_at   timestamptz not null default now()
);

alter table host_review_notices enable row level security;

-- Everyone who is already a member was there before the hosts were asked:
-- hosts review them on their own screen (Host → Members), not by email.
insert into host_review_notices (member_id)
select id from members
on conflict (member_id) do nothing;
