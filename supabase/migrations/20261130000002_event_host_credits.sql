-- Photos and credits for calendar events (Greg, 2026-11-30).
--
-- A host sends a photo of the group after an event they hosted; an admin pays
-- the credit ($150 unless changed) or turns it down. Old rounds keep their own
-- tables (hosted_event_proofs, award_host_event_credit).
--
-- One photo per event, and one credit per host, venue and day however many
-- events they hosted there: the partial unique index holds that against two
-- uploads at once. The host, venue and date are copied here when the photo is
-- sent, so a later edit of the event can't move a credit to someone else.
--
-- Additive. Rules: src/lib/events/host-credit.ts.

create table if not exists event_host_proofs (
  id              uuid primary key default gen_random_uuid(),
  event_id        uuid not null unique references events(id) on delete restrict,
  host_member_id  uuid not null references members(id) on delete cascade,
  course_id       uuid not null references courses(id) on delete restrict,
  event_date      date not null,
  image_url       text not null,
  status          text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  decline_reason  text,
  reviewed_by     uuid references members(id) on delete set null,
  reviewed_at     timestamptz,
  -- The credit it earned.
  ledger_id       uuid unique references credit_ledger(id) on delete restrict,
  -- The copy made in GHL's media library on approval.
  ghl_media_id    text,
  ghl_media_url   text,
  created_at      timestamptz not null default now(),
  updated_at      timestamptz not null default now()
);

create unique index if not exists event_host_proofs_one_per_day_idx
  on event_host_proofs (host_member_id, course_id, event_date)
  where status in ('pending', 'approved');
create index if not exists event_host_proofs_status_idx on event_host_proofs (status, created_at);

drop trigger if exists event_host_proofs_updated_at on event_host_proofs;
create trigger event_host_proofs_updated_at
  before update on event_host_proofs
  for each row execute function update_updated_at();

-- Read and written only through service-role routes.
alter table event_host_proofs enable row level security;

-- The reminder 5 hours after the tee time, once per event.
alter table events
  add column if not exists photo_reminder_sent boolean not null default false;

-- Pays the credit and marks the photo approved, together. p_image_url is the
-- photo the admin looked at: one replaced since is refused.
create or replace function award_event_host_credit(
  p_proof_id   uuid,
  p_image_url  text,
  p_amount     numeric,
  p_note       text,
  p_created_by uuid
) returns credit_ledger
language plpgsql
security definer
set search_path = public
as $$
declare
  v_proof  event_host_proofs;
  v_amount numeric(10,2) := round(p_amount, 2);
  v_row    credit_ledger;
begin
  select * into v_proof from event_host_proofs where id = p_proof_id for update;
  if not found then
    raise exception 'PROOF_NOT_FOUND' using errcode = 'P0001';
  end if;
  if v_proof.status <> 'pending' then
    raise exception 'PROOF_NOT_PENDING' using errcode = 'P0001';
  end if;
  if v_proof.image_url is distinct from p_image_url then
    raise exception 'PHOTO_CHANGED' using errcode = 'P0001';
  end if;
  if v_amount is null or v_amount <= 0 then
    raise exception 'INVALID_AMOUNT' using errcode = 'P0001';
  end if;

  insert into credit_ledger (member_id, host_id, kind, amount, note, created_by)
  values (
    v_proof.host_member_id,
    (select id from hosts where member_id = v_proof.host_member_id limit 1),
    'earned',
    v_amount,
    coalesce(nullif(btrim(coalesce(p_note, '')), ''), 'Event credit approved'),
    p_created_by
  )
  returning * into v_row;

  update event_host_proofs
  set status = 'approved', ledger_id = v_row.id, decline_reason = null,
      reviewed_by = p_created_by, reviewed_at = now()
  where id = p_proof_id;

  return v_row;
end;
$$;

revoke all on function award_event_host_credit(uuid, text, numeric, text, uuid) from public, anon, authenticated;
grant execute on function award_event_host_credit(uuid, text, numeric, text, uuid) to service_role;
