-- Host assessments (Greg, 2026-12-20).
--
-- A host with no event on the calendar more than 30 days ahead is Greg's to
-- assess: continue them or revoke their host status. Rules in
-- src/lib/hosts/assessment.ts; the screen is Admin → Hosts → Assessments.
--
--   host_assessments              one row per decision.
--     review_on                   (continue) not asked about again before this day
--     had_membership              (revoke) they held a membership of their own
--     grace_ends_on               (revoke) first day without member access, for
--                                 someone whose membership came only from hosting
--     grace_ended_at              the daily cron took the grace tag off
--     billing_resumed_at          an admin ticked off resuming their Stripe
--                                 subscription, which is done by hand for now
--   hosts.assessment_notified_at  admins have been told this host is due;
--                                 cleared by a decision, or once they post
--
-- RLS on and no policies: service role only, behind withAdminAuth / CRON_SECRET.
-- Additive.

create table if not exists host_assessments (
  id                 uuid primary key default gen_random_uuid(),
  host_id            uuid not null references hosts(id) on delete cascade,
  member_id          uuid not null references members(id) on delete cascade,
  decision           text not null check (decision in ('continue', 'revoke')),
  decided_by         uuid references members(id) on delete set null,
  decided_at         timestamptz not null default now(),
  review_on          date,
  had_membership     boolean,
  grace_ends_on      date,
  grace_ended_at     timestamptz,
  billing_resumed_at timestamptz
);

create index if not exists host_assessments_host_idx on host_assessments (host_id, decided_at desc);
create index if not exists host_assessments_grace_idx on host_assessments (grace_ends_on)
  where grace_ends_on is not null and grace_ended_at is null;

alter table host_assessments enable row level security;

alter table hosts add column if not exists assessment_notified_at timestamptz;
