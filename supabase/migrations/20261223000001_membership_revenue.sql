-- Membership revenue (Greg, 2026-12-23): Insights → Revenue.
--
-- The money itself is read live from Stripe and never stored. Two things are:
--
--   membership_revenue_forecasts  what each month was expected to bring in, kept
--                                 on the 1st by /api/cron/revenue-forecast, so
--                                 the month can be compared with it afterwards
--   membership_billing_decisions  what Greg decided about a member with no
--                                 subscription: free, pays another way, or
--                                 still to follow up
--
-- RLS on and no policies: service role only, behind withAdminAuth / CRON_SECRET.
-- Additive.

create table if not exists membership_revenue_forecasts (
  month          date primary key check (extract(day from month) = 1),
  expected_cents integer not null,
  paying_members integer not null,
  created_at     timestamptz not null default now()
);

create table if not exists membership_billing_decisions (
  member_id  uuid primary key references members(id) on delete cascade,
  decision   text not null check (decision in ('free', 'pays_elsewhere', 'follow_up')),
  decided_by uuid references members(id) on delete set null,
  decided_at timestamptz not null default now()
);

alter table membership_revenue_forecasts enable row level security;
alter table membership_billing_decisions enable row level security;
