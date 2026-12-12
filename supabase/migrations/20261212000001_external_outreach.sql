-- External Outreach (Greg, 2026-12-12): a paid prospecting service offered
-- beside Curated Introductions, at More → External Outreach.
--
-- A member describes their Ideal Client Profile (industries, company size by
-- employees or by revenue, roles, years of experience) and either books a call
-- (Discuss) or starts the service (Start: a $500 Stripe invoice, due in 7 days).
-- Thirty days after a start they're emailed to end, renew as is, or renew with
-- edits.
--
--   external_outreach_requests  the log: one row per form sent (Discuss, Start,
--                               a renewal). Admin → Curated Introductions →
--                               External Outreach downloads it as a CSV.
--   external_outreach_periods   one row per month started or renewed, with its
--                               invoice and the renewal email's stamp.
--
-- Rules: src/lib/outreach/rules.ts. RLS on and no policies: read and written
-- only by the service role, behind withAuth / withAdminAuth / the cron.

create table if not exists external_outreach_requests (
  id              uuid primary key default gen_random_uuid(),
  member_id       uuid references members(id) on delete set null,
  member_name     text not null default '',      -- as it was when sent
  member_email    text not null default '',
  action          text not null check (action in ('discuss', 'start', 'renew', 'renew_edited')),
  industries      text[] not null default '{}',
  industry_other  text,
  size_metric     text check (size_metric in ('employees', 'revenue')),
  company_sizes   text[] not null default '{}',
  roles           text[] not null default '{}',
  role_other      text,
  experience      text[] not null default '{}',
  message         text,
  created_at      timestamptz not null default now()
);

create index if not exists external_outreach_requests_member_idx on external_outreach_requests (member_id, created_at desc);
create index if not exists external_outreach_requests_created_idx on external_outreach_requests (created_at desc);

alter table external_outreach_requests enable row level security;

create table if not exists external_outreach_periods (
  id                    uuid primary key default gen_random_uuid(),
  member_id             uuid not null references members(id) on delete cascade,
  request_id            uuid references external_outreach_requests(id) on delete set null,
  amount                numeric(10, 2) not null,
  status                text not null default 'invoiced' check (status in ('pending', 'invoiced', 'paid', 'void', 'ended')),
  started_at            timestamptz not null default now(),
  stripe_invoice_id     text,
  invoice_url           text,
  invoice_number        text,
  failure_reason        text,
  renewal_email_sent_at timestamptz,
  ended_at              timestamptz,
  created_at            timestamptz not null default now()
);

create index if not exists external_outreach_periods_member_idx on external_outreach_periods (member_id, started_at desc);
create index if not exists external_outreach_periods_invoice_idx on external_outreach_periods (stripe_invoice_id);

alter table external_outreach_periods enable row level security;
