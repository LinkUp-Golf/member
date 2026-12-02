-- The AI visibility benchmark (Greg, 2026-12-02): once a month the app asks an
-- AI assistant the questions a prospective member would ask and records
-- whether LinkUp Golf came up. One row per question per run
-- (src/lib/ai-visibility, /api/cron/ai-visibility).
--
-- RLS on, no policies: read and written only by the service role.
--
-- Additive.

create table if not exists ai_visibility_checks (
  id              uuid primary key default gen_random_uuid(),
  -- One run asks every question; its rows share this.
  run_id          uuid not null,
  -- Which assistant: 'claude' for now; ChatGPT, Gemini, Perplexity later.
  engine          text not null,
  model           text not null,
  prompt          text not null,
  answer          text,
  mentioned       boolean not null default false,
  -- 1 = named before every competitor; null when not named.
  rank            integer,
  competitors     text[] not null default '{}',
  linkup_cited    boolean not null default false,
  linkup_searched boolean not null default false,
  -- Hostnames the answer cited.
  sources         text[] not null default '{}',
  excerpt         text,
  -- Set when the question got no answer; the rest of the row is then empty.
  error           text,
  created_at      timestamptz not null default now()
);

create index if not exists ai_visibility_checks_run_idx on ai_visibility_checks (engine, created_at desc);

alter table ai_visibility_checks enable row level security;
