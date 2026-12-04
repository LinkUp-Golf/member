-- Curated Introductions, Phase 3, piece 1 (2026-12-03): written answers, the
-- AI's reading of them, and industry / role lists that grow by themselves.
-- Plan: docs/curated-introductions/phase-3-plan.md.
--
-- Additive; nothing reads these yet. Both tables have RLS on and no policies:
-- read and written only by the service role, like member_match_profiles,
-- since the answers and the reading hold private preferences.

-- ---- Industries and roles -------------------------------------------------
-- The lists the AI files a member's words under. Seeded from the survey's
-- current lists plus three the Phase 2 test found missing. When a member names
-- one that isn't here, the AI adds it (source 'member'); an admin folds a
-- near-duplicate into another with merged_into, which every reader follows.

create table if not exists public.match_categories (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('industry', 'role')),
  label text not null,
  -- The label lower-cased with punctuation dropped: what "the same one" means.
  key text not null,
  source text not null default 'seed' check (source in ('seed', 'member', 'admin')),
  merged_into uuid references public.match_categories(id) on delete set null,
  -- The value the old checkbox survey stored for this choice, so existing
  -- answers can be read as categories (Phase 5).
  legacy_value text,
  created_at timestamptz not null default now(),
  unique (kind, key)
);

alter table public.match_categories enable row level security;

insert into public.match_categories (kind, label, key, source, legacy_value) values
  ('industry', 'Professional Services (Legal)',      'professional services legal',      'seed', 'Professional Services (Legal)'),
  ('industry', 'Professional Services (Accounting)', 'professional services accounting', 'seed', 'Professional Services (Accounting)'),
  ('industry', 'Professional Services (Consulting)', 'professional services consulting', 'seed', 'Professional Services (Consulting)'),
  ('industry', 'Capital Provider',                   'capital provider',                 'seed', 'Capital Provider'),
  ('industry', 'Insurance',                          'insurance',                        'seed', 'Insurance'),
  ('industry', 'Business Software',                  'business software',                'seed', 'Business Software'),
  ('industry', 'Business Services',                  'business services',                'seed', 'Business Services'),
  ('industry', 'HR & Recruitment',                   'hr and recruitment',               'seed', 'HR & Recruitment'),
  ('industry', 'Real Estate',                        'real estate',                      'seed', 'Real Estate'),
  ('industry', 'Healthcare / Life Sciences',         'healthcare life sciences',         'seed', 'Healthcare / Life Sciences'),
  ('industry', 'Financial Services',                 'financial services',               'seed', 'Financial Services'),
  ('industry', 'Technology',                         'technology',                       'seed', 'Technology'),
  ('industry', 'Non-profit',                         'non profit',                       'seed', 'Non-profit'),
  ('industry', 'Digital Assets / Crypto',            'digital assets crypto',            'seed', null),
  ('industry', 'Private Investors / High-Net-Worth Individuals', 'private investors high net worth individuals', 'seed', null),
  ('industry', 'Cost-Reduction / Operations Consulting', 'cost reduction operations consulting', 'seed', null),
  ('role', 'Founder / Owner / CEO', 'founder owner ceo', 'seed', 'founder'),
  ('role', 'Finance',               'finance',           'seed', 'finance'),
  ('role', 'Marketing',             'marketing',         'seed', 'marketing'),
  ('role', 'Operations',            'operations',        'seed', 'operations'),
  ('role', 'Development',           'development',       'seed', 'development'),
  ('role', 'IT',                    'it',                'seed', 'it'),
  ('role', 'HR',                    'hr',                'seed', 'hr'),
  ('role', 'Sales',                 'sales',             'seed', 'sales'),
  ('role', 'Legal',                 'legal',             'seed', 'legal')
on conflict (kind, key) do nothing;

-- ---- Written answers and the AI's reading ---------------------------------
-- One row per member. answers holds the six written answers; reading is what
-- the AI made of them (category ids, golf habits, deal-breakers, gender / age
-- requests, what it was unsure of). read_hash is the answers_hash the reading
-- came from: the AI is asked again only when the two differ.

create table if not exists public.member_match_readings (
  member_id uuid primary key references public.members(id) on delete cascade,
  answers jsonb not null default '{}'::jsonb,
  answers_hash text,
  reading jsonb,
  read_hash text,
  -- pending: answers saved, not read yet (or changed since)
  -- read: reading matches the answers
  -- failed: the last attempt failed; error says why, and the next save retries
  status text not null default 'pending' check (status in ('pending', 'read', 'failed')),
  error text,
  model text,
  read_at timestamptz,
  updated_at timestamptz not null default now()
);

alter table public.member_match_readings enable row level security;

comment on table public.member_match_readings is
  'Curated Introductions written answers and the AI reading of them. Private: service role only.';
comment on table public.match_categories is
  'Curated Introductions industries and roles; grows when members name new ones. Service role only.';
