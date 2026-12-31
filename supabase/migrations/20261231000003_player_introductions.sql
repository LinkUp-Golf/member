-- After a round each player is asked who the people they met should be
-- introduced to (Greg, 2026-12-31). Introductions only, never what they
-- learned about anyone. If they name some, they get one reminder a week later.
-- Rules: src/lib/player-introductions/rules.ts.
--
--   player_intro_requests  one email to one player about one venue-day.
--                          `people` is who it named, so nobody is asked about
--                          the same person twice. reminded_at: the one reminder.
--   player_intro_replies   `body` is held only until it's been read, then
--                          cleared: nothing but the introductions is kept.
--   player_introductions   in the member's own words, for their reminder.
--                          Deleted once that has gone.
--
-- RLS on and no policies: service role only. No screen reads these. Additive.

create table if not exists player_intro_requests (
  id                   uuid primary key default gen_random_uuid(),
  token                text not null unique,
  course_id            uuid not null references courses(id) on delete cascade,
  event_date           date not null,
  member_id            uuid not null references members(id) on delete cascade,
  people               jsonb not null default '[]'::jsonb,
  first_introduced_at  timestamptz,
  reminded_at          timestamptz,
  created_at           timestamptz not null default now(),
  unique (course_id, event_date, member_id)
);

create index if not exists player_intro_requests_member_idx
  on player_intro_requests (member_id, created_at desc);
create index if not exists player_intro_requests_remind_idx
  on player_intro_requests (first_introduced_at) where reminded_at is null;

create table if not exists player_intro_replies (
  id               uuid primary key default gen_random_uuid(),
  request_id       uuid not null references player_intro_requests(id) on delete cascade,
  resend_email_id  text not null unique,
  body             text,
  status           text not null default 'pending' check (status in ('pending', 'done', 'failed')),
  attempts         integer not null default 0,
  last_attempt_at  timestamptz,
  created_at       timestamptz not null default now()
);

create index if not exists player_intro_replies_open_idx
  on player_intro_replies (created_at) where status = 'pending';

create table if not exists player_introductions (
  id           uuid primary key default gen_random_uuid(),
  request_id   uuid not null references player_intro_requests(id) on delete cascade,
  reply_id     uuid not null references player_intro_replies(id) on delete cascade,
  position     integer not null,
  person_name  text not null default '',
  body         text not null,
  created_at   timestamptz not null default now(),
  unique (reply_id, position)
);

create index if not exists player_introductions_request_idx on player_introductions (request_id);

alter table player_intro_requests enable row level security;
alter table player_intro_replies  enable row level security;
alter table player_introductions  enable row level security;
