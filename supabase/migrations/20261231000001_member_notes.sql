-- What hosts learn about the people they play with (Greg, 2026-12-31).
--
-- The evening of a round the host is emailed the names of everyone who played
-- and replies with what they learned. The reply is sorted by player into dated
-- notes. Only the owner reads them (src/lib/auth/owner.ts), not other admins.
-- Rules: src/lib/host-notes/rules.ts.
--
--   host_note_requests  one email to one host about one venue-day. Written
--                       before sending, so nobody is asked twice. `players` is
--                       who was listed: [{ member_id, name }], in order.
--   host_note_replies   a host's reply, kept as they wrote it.
--                         pending: not sorted yet (retried by the cron)
--                         sorted:  done
--                         review:  something in it is the owner's to place
--   member_notes        one note about one person. member_id is null for a
--                       named guest, who has no account.
--
-- RLS on and no policies: service role only. Additive.

create table if not exists host_note_requests (
  id              uuid primary key default gen_random_uuid(),
  token           text not null unique,
  course_id       uuid not null references courses(id) on delete cascade,
  event_date      date not null,
  host_member_id  uuid not null references members(id) on delete cascade,
  players         jsonb not null default '[]'::jsonb,
  created_at      timestamptz not null default now(),
  unique (course_id, event_date, host_member_id)
);

create index if not exists host_note_requests_host_idx
  on host_note_requests (host_member_id, created_at desc);

create table if not exists host_note_replies (
  id               uuid primary key default gen_random_uuid(),
  request_id       uuid not null references host_note_requests(id) on delete cascade,
  resend_email_id  text not null unique,
  from_address     text not null,
  body             text not null,
  status           text not null default 'pending' check (status in ('pending', 'sorted', 'review')),
  reason           text,
  unsorted         text[] not null default '{}',
  not_there        text[] not null default '{}',
  attempts         integer not null default 0,
  last_attempt_at  timestamptz,
  created_at       timestamptz not null default now()
);

create index if not exists host_note_replies_open_idx
  on host_note_replies (status) where status <> 'sorted';

create table if not exists member_notes (
  id                uuid primary key default gen_random_uuid(),
  member_id         uuid references members(id) on delete cascade,
  person_name       text not null,
  author_member_id  uuid references members(id) on delete set null,
  course_id         uuid references courses(id) on delete set null,
  round_date        date not null,
  body              text not null,
  reply_id          uuid references host_note_replies(id) on delete set null,
  -- The person's place in the request's list, when the reply was sorted
  -- automatically: a retry can't write the same note twice. Null when placed
  -- by hand.
  player_index      integer,
  created_at        timestamptz not null default now(),
  unique (reply_id, player_index)
);

create index if not exists member_notes_member_idx on member_notes (member_id, round_date desc);

alter table host_note_requests enable row level security;
alter table host_note_replies  enable row level security;
alter table member_notes       enable row level security;
