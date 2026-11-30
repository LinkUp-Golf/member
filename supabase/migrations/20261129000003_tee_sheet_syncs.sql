-- Syncs of the Captain venue's (Aviara's) own tee sheet with the calendar, run
-- by the Chrome extension in chrome-extension/aviara-sync. The extension posts
-- what the club's sheet says; the app works out the changes
-- (src/lib/tee-sheet/plan.ts), and the extension makes them and posts the sheet
-- again. One row per sync: the history on Admin -> Tee Sheet, and how the app
-- knows when a sync hasn't run.
--
-- The extension's code is kept hashed in app_settings
-- ('tee_sheet_extension').
--
-- Additive.

create table if not exists tee_sheet_syncs (
  id           uuid primary key default gen_random_uuid(),
  course_id    uuid not null references courses(id) on delete cascade,
  -- 'check': compared only. 'enter': the changes were made too.
  mode         text not null check (mode in ('check', 'enter')),
  -- Entered without somebody approving each change first.
  automatic    boolean not null default false,
  -- 'running' until the extension reports back; a run it abandons stays so.
  status       text not null check (status in ('running', 'done', 'failed')),
  -- [{ confirmation, slot, from, to, kind, date, time, ok?, error? }]
  changes      jsonb not null default '[]'::jsonb,
  -- What is still different once it finished: [{ ... }] as changes.
  pending      jsonb not null default '[]'::jsonb,
  -- [{ kind, date, time, text }]
  problems     jsonb not null default '[]'::jsonb,
  reservations integer not null default 0,
  error        text,
  started_at   timestamptz not null default now(),
  finished_at  timestamptz
);

create index if not exists tee_sheet_syncs_started_idx on tee_sheet_syncs (course_id, started_at desc);

-- Read and written only through the service role.
alter table tee_sheet_syncs enable row level security;
