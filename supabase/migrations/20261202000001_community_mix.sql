-- Community Mix: each community's recruitment slots and targets, how each
-- member is classified against them, and who may open the dashboard.
--
-- Greg, 2026-12-02. The first widget of the business dashboard (/insights)
-- compares a community's members with the mix Greg planned for it, so he can
-- point recruiting at the slots that need people. Targets are guidance, not
-- quotas: what matters is balance. Rules: src/lib/insights/mix.ts.
--
-- Additive only. Every table is RLS on with no policies: read and written only
-- through service-role routes that check the viewer first.

-- ---- A community's slots -----------------------------------------------------
-- category groups slots on the widget (Owner / Exec, Professional Services…);
-- target is how many members Greg planned for the slot. watch = 'strict' marks
-- the slots that are easy to over-recruit and spoil events when they are
-- (real estate agents, wealth managers, life insurance agents).
create table if not exists community_slots (
  id            uuid primary key default gen_random_uuid(),
  community_id  uuid not null references communities(id) on delete cascade,
  category      text not null,
  name          text not null,
  target        integer not null default 0 check (target >= 0),
  watch         text not null default 'none' check (watch in ('none', 'strict')),
  sort_order    integer not null default 0,
  active        boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  unique (community_id, name)
);

drop trigger if exists community_slots_updated_at on community_slots;
create trigger community_slots_updated_at
  before update on community_slots
  for each row execute function update_updated_at();

alter table community_slots enable row level security;

-- ---- Which slots a member fills ----------------------------------------------
-- More than one is allowed: a CFO at a tech company is both (Greg: count them
-- in both for now, decide at 150 members).
create table if not exists member_mix_slots (
  member_id   uuid not null references members(id) on delete cascade,
  slot_id     uuid not null references community_slots(id) on delete cascade,
  created_at  timestamptz not null default now(),
  primary key (member_id, slot_id)
);

create index if not exists member_mix_slots_slot_idx on member_mix_slots (slot_id);

alter table member_mix_slots enable row level security;

-- ---- A member's level and company stage --------------------------------------
-- level: decision_maker (owner, founder, C-suite, investor) should dominate
-- every community; advisor covers the people who sell a service. company_stage
-- watches for too many startups or too many large-enterprise executives.
create table if not exists member_mix_profiles (
  member_id      uuid primary key references members(id) on delete cascade,
  level          text check (level in ('decision_maker', 'senior_leader', 'advisor')),
  company_stage  text check (company_stage in ('startup', 'established', 'enterprise')),
  classified_by  uuid references members(id) on delete set null,
  classified_at  timestamptz,
  updated_at     timestamptz not null default now()
);

drop trigger if exists member_mix_profiles_updated_at on member_mix_profiles;
create trigger member_mix_profiles_updated_at
  before update on member_mix_profiles
  for each row execute function update_updated_at();

alter table member_mix_profiles enable row level security;

-- ---- A community's balance limits --------------------------------------------
alter table communities
  add column if not exists mix_decision_maker_min integer not null default 60
    check (mix_decision_maker_min between 0 and 100),
  add column if not exists mix_startup_max integer not null default 30
    check (mix_startup_max between 0 and 100),
  add column if not exists mix_enterprise_max integer not null default 30
    check (mix_enterprise_max between 0 and 100);

-- ---- Dashboard-only viewers --------------------------------------------------
-- Admins always see the dashboard. Anyone else listed here may sign in (any GHL
-- contact may) and sees the dashboard alone, read-only. Kept by address so a
-- viewer can be added before they have ever signed in.
create table if not exists dashboard_viewers (
  email       text primary key check (email = lower(email)),
  name        text,
  granted_by  uuid references members(id) on delete set null,
  created_at  timestamptz not null default now()
);

alter table dashboard_viewers enable row level security;

-- ---- San Diego's slots, from Greg's "LinkUp Member Targets" sheet ------------
-- The sheet's single Insurance Brokers slot (4) is split: life insurance is on
-- the strict watch list, commercial insurance isn't (Greg, 2026-12-02).
with sd as (select id from communities where slug = 'san-diego')
insert into community_slots (community_id, category, name, target, watch, sort_order)
select sd.id, s.category, s.name, s.target, s.watch, s.sort_order
from sd, (values
  ('Owner / Exec',          'Life Sciences (Biotech/Med Device)', 20, 'none',    10),
  ('Owner / Exec',          'Technology / SaaS / AI',             16, 'none',    20),
  ('Owner / Exec',          'Aerospace & Defense',                11, 'none',    30),
  ('Owner / Exec',          'Consumer / eCommerce',                7, 'none',    40),
  ('Owner / Exec',          'Manufacturing / Industrial',          9, 'none',    50),
  ('Owner / Exec',          'Business Services Firms',             8, 'none',    60),
  ('Owner / Exec',          'Hospitality / Leisure / Golf',        5, 'none',    70),
  ('Owner / Exec',          'Other',                               5, 'none',    80),
  ('Professional Services', 'Attorneys',                          11, 'none',   110),
  ('Professional Services', 'CPAs / Tax',                          8, 'none',   120),
  ('Professional Services', 'Fractional CXOs',                     6, 'none',   130),
  ('Professional Services', 'Recruiters',                          9, 'none',   140),
  ('Professional Services', 'Consultants',                         5, 'none',   150),
  ('Professional Services', 'Marketing Agencies',                  7, 'none',   160),
  ('Professional Services', 'Life Insurance',                      2, 'strict', 170),
  ('Professional Services', 'Commercial Insurance',                2, 'none',   180),
  ('Capital Providers',     'Commercial Bankers',                  8, 'none',   210),
  ('Capital Providers',     'Wealth Managers',                     8, 'strict', 220),
  ('Capital Providers',     'Private Equity/Search',               4, 'none',   230),
  ('Capital Providers',     'Venture Capital',                     3, 'none',   240),
  ('Capital Providers',     'Private Lenders',                     3, 'none',   250),
  ('Real Estate',           'Commercial Brokers',                  6, 'none',   310),
  ('Real Estate',           'Residential Luxury Agents',           5, 'strict', 320),
  ('Real Estate',           'Developers / Investors',              6, 'none',   330),
  ('Real Estate',           'Construction / GC',                   4, 'none',   340),
  ('Real Estate',           'RE Lenders',                          4, 'none',   350),
  ('Tech / Ops',            'IT / MSP',                            6, 'none',   410),
  ('Tech / Ops',            'Cybersecurity',                       3, 'none',   420),
  ('Tech / Ops',            'Software Providers',                  5, 'none',   430),
  ('Tech / Ops',            'Ops / HR Consultants',                6, 'none',   440),
  ('Tech / Ops',            'Data / AI',                           3, 'none',   450),
  ('Connectors',            'Community Leaders',                   3, 'none',   510),
  ('Connectors',            'Media / Podcast',                     2, 'none',   520),
  ('Connectors',            'Nonprofit Leaders',                   2, 'none',   530),
  ('Connectors',            'Super Connectors',                    3, 'none',   540)
) as s(category, name, target, watch, sort_order)
on conflict (community_id, name) do nothing;

-- ---- The members the sheet already placed ------------------------------------
-- The 25 marked Active when Greg last updated it. Matched on first and last
-- name, and only where exactly one member has that name; anyone not matched is
-- left for the dashboard's "Needs classifying" list. Their level isn't set
-- here: the dashboard suggests it from the title and an admin confirms it.
with placed(first_name, last_name, slot) as (values
  ('JP',      'Headley',      'Life Sciences (Biotech/Med Device)'),
  ('Robert',  'Beltran',      'Life Sciences (Biotech/Med Device)'),
  ('James',   'Lee',          'Technology / SaaS / AI'),
  ('Robbie',  'Dapper',       'Technology / SaaS / AI'),
  ('Larry',   'Olivas',       'Technology / SaaS / AI'),
  ('Jim',     'O''Grady',     'Technology / SaaS / AI'),
  ('John',    'Pulitano',     'Consumer / eCommerce'),
  ('Caleb',   'Fitzpatrick',  'Consumer / eCommerce'),
  ('Annette', 'de Lancey',    'Consumer / eCommerce'),
  ('Jeff',    'Ziegler',      'Business Services Firms'),
  ('Kevin',   'Haglof',       'Consultants'),
  ('Tony',    'Carmean',      'Marketing Agencies'),
  ('Tyler',   'Hale',         'Commercial Bankers'),
  ('Vincent', 'Matranga',     'Commercial Bankers'),
  ('Byron',   'Dyck',         'Wealth Managers'),
  ('Brock',   'Bracamontes',  'Wealth Managers'),
  ('Zakk',    'Cohodes',      'Wealth Managers'),
  ('Wade',    'Blair',        'Commercial Brokers'),
  ('Tim',     'Lopez',        'Commercial Brokers'),
  ('Alex',    'Nunn',         'Commercial Brokers'),
  ('Dan',     'DeBacco',      'Residential Luxury Agents'),
  ('Terry',   'McLaughlin',   'Developers / Investors'),
  ('Sam',     'Sailors',      'Cybersecurity'),
  ('Ben',     'Payne',        'Software Providers'),
  ('Bill',    'Payne',        'Nonprofit Leaders')
),
matched as (
  select p.slot, min(m.id::text)::uuid as member_id
  from placed p
  join members m
    on lower(trim(m.first_name)) = lower(p.first_name)
   and lower(trim(m.last_name))  = lower(p.last_name)
  group by p.first_name, p.last_name, p.slot
  having count(*) = 1
)
insert into member_mix_slots (member_id, slot_id)
select matched.member_id, cs.id
from matched
join community_slots cs
  on cs.name = matched.slot
 and cs.community_id = (select id from communities where slug = 'san-diego')
on conflict do nothing;
