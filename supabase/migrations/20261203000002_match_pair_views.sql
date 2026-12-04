-- Curated Introductions, Phase 3 piece 4: the AI's view of a pair, asked for
-- only when an admin presses Ask AI. Kept so it's shown again (and not paid
-- for again) until either member changes their answers: answers_hash is both
-- members' answers when it was asked (src/lib/matching/reading/pair.ts).
--
-- One row per pair, member_a < member_b. RLS on and no policies, like
-- member_match_readings: read and written only through the service role,
-- shown only on the admin screen.

create table if not exists public.match_pair_views (
  member_a     uuid not null references public.members(id) on delete cascade,
  member_b     uuid not null references public.members(id) on delete cascade,
  answers_hash text not null,
  view         jsonb not null,
  verdict      text not null check (verdict in ('introduce', 'maybe', 'skip')),
  model        text,
  asked_by     uuid,
  asked_at     timestamptz not null default now(),
  primary key (member_a, member_b),
  check (member_a < member_b)
);

alter table public.match_pair_views enable row level security;

comment on table public.match_pair_views is
  'Curated Introductions: the AI''s view of a pair, asked by an admin. Admin screen only; never shown to members.';
