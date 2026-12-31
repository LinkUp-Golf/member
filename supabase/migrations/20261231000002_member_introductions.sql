-- Introductions a host suggested for someone they played with (Greg,
-- 2026-12-31): kept apart from the notes about the person, so they can be
-- followed up. Rules: src/lib/host-notes/rules.ts. Needs 20261231000001.
--
--   kind    introduction: the player should meet someone
--           host_lead:    somebody who could host for LinkUp
--           member_lead:  somebody who could join LinkUp
--   who     the person suggested, as the host named them
--   status  open, done, or dropped (not pursuing)
--
-- RLS on and no policies: service role only, behind withOwnerAuth. Additive.

create table if not exists member_introductions (
  id                uuid primary key default gen_random_uuid(),
  member_id         uuid references members(id) on delete cascade,
  person_name       text not null,
  who               text not null default '',
  kind              text not null default 'introduction'
                    check (kind in ('introduction', 'host_lead', 'member_lead')),
  body              text not null,
  status            text not null default 'open' check (status in ('open', 'done', 'dropped')),
  author_member_id  uuid references members(id) on delete set null,
  course_id         uuid references courses(id) on delete set null,
  round_date        date not null,
  reply_id          uuid references host_note_replies(id) on delete set null,
  -- Its place in the sorted reply: a retry can't write it twice. Null by hand.
  position          integer,
  created_at        timestamptz not null default now(),
  unique (reply_id, position)
);

create index if not exists member_introductions_member_idx on member_introductions (member_id);
create index if not exists member_introductions_open_idx on member_introductions (created_at) where status = 'open';

alter table member_introductions enable row level security;
