-- Members who don't want the "Members helping members" emails (Greg,
-- 2026-12-31): the evening one and its reminder, nothing else LinkUp sends.
-- A row is an opt-out; deleting it starts the emails again. Written by the link
-- in those emails (/api/email/introductions). RLS on and no policies: service
-- role only. Additive.

create table if not exists player_intro_opt_outs (
  member_id   uuid primary key references members(id) on delete cascade,
  created_at  timestamptz not null default now()
);

alter table player_intro_opt_outs enable row level security;
