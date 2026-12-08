-- Partner trials: a free month of LinkUp for a partner league's members
-- (BabesGolf first; Greg, 2026-12-07).
--
-- A partner is given one code a month (BabesGolf-Jan-27). Anyone with it signs
-- up at /join/<partner> with no payment details and gets full access for 30
-- days. One trial per person per partner, ever, by email or by phone: GHL can't
-- enforce that across codes, so these tables do.
--
--   partner_trial_codes  the codes; usable from issued_on to valid_until.
--   partner_trials       one row per person who used one.
--
-- Rules: src/lib/partners/trial.ts. RLS on and no policies: read and written
-- only by the service role (the public sign-up route, the daily cron, admins).

create table if not exists partner_trial_codes (
  id          uuid primary key default gen_random_uuid(),
  partner     text not null,
  code        text not null,
  issued_on   date not null default current_date,
  valid_until date not null,
  created_by  uuid references members(id) on delete set null,
  created_at  timestamptz not null default now(),
  check (valid_until >= issued_on)
);

-- Codes are typed by people: one code per spelling, ignoring case and spaces.
create unique index if not exists partner_trial_codes_code_idx on partner_trial_codes (lower(trim(code)));

alter table partner_trial_codes enable row level security;

create table if not exists partner_trials (
  id             uuid primary key default gen_random_uuid(),
  partner        text not null,
  code_id        uuid references partner_trial_codes(id) on delete set null,
  code           text not null,                 -- as it was, should the code row go
  first_name     text not null,
  last_name      text not null,
  email          text not null,
  phone          text not null,
  email_norm     text not null,                 -- lower-cased
  phone_norm     text not null,                 -- digits, last ten
  ghl_contact_id text,
  started_on     date not null,                 -- venue's calendar day
  expires_on     date not null,                 -- first day without access
  status         text not null default 'active' check (status in ('active', 'ended', 'converted')),
  reminder_sent_at timestamptz,
  ended_at       timestamptz,
  created_at     timestamptz not null default now()
);

-- One trial per person per partner, ever. Two indexes so either one matching
-- refuses the second sign-up, and a race between two tabs too.
create unique index if not exists partner_trials_email_idx on partner_trials (partner, email_norm);
create unique index if not exists partner_trials_phone_idx on partner_trials (partner, phone_norm);
create index if not exists partner_trials_active_idx on partner_trials (status, expires_on);
create index if not exists partner_trials_contact_idx on partner_trials (ghl_contact_id);

alter table partner_trials enable row level security;
