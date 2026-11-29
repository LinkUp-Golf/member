-- Email concierge (2026-11-29): one row per email that reached the concierge
-- through info@linkup.golf, with what it decided and what it said.
--
-- Two jobs. It is the claim that stops a retried Resend webhook answering
-- the same email twice (resend_email_id is unique, and the row is written
-- before anything is sent). And it is the record Greg reads to check the
-- concierge's answers.
--
-- Additive. RLS on with no policies: read and written only by the service
-- role, since it holds members' email addresses and what they asked.

create table if not exists public.concierge_messages (
  id uuid primary key default gen_random_uuid(),
  resend_email_id text not null unique,
  message_id text,
  from_address text not null,
  member_id uuid references public.members(id) on delete set null,
  subject text,
  question text,
  -- received: claimed, not finished (a crash leaves it here)
  -- replied: the member was answered
  -- needs_human: the concierge chose not to answer; Greg was told
  -- ignored: not a person writing to us (auto-reply, our own mail, unknown sender, over the daily limit)
  -- failed: something broke; Greg was told if possible
  status text not null default 'received'
    check (status in ('received', 'replied', 'needs_human', 'ignored', 'failed')),
  reason text,
  reply text,
  created_at timestamptz not null default now(),
  replied_at timestamptz
);

create index if not exists concierge_messages_from_created
  on public.concierge_messages (from_address, created_at desc);

alter table public.concierge_messages enable row level security;
