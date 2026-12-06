-- The host model replaces the community Captain (Greg, 2026-12-05).
--
-- What the Captain did at the Captain venue (Aviara) now belongs to the venue:
--
--   courses.lead_host_member_id  the venue's lead host: new events start with
--                                them as host, they're the name in slot 1 of
--                                the club's own tee sheet, and they're warned
--                                about events the club hasn't confirmed.
--   courses.tee_sheet_synced     LinkUp keeps this club's tee sheet (the Chrome
--                                extension, Admin → Tee Sheet): admins are told
--                                of every roster change, not the event's host.
--
-- Both are filled from the Captain columns, by id (production's Aviara is
-- named "Aviara", so a lookup by name would miss it). The lead host is also
-- made an approved host at that venue, since there is no Captain to fall back
-- on any more.
--
-- Additive only. communities.captain_member_id / captain_venue_id are kept,
-- with their data, so the Captain model can be restored from the git tag
-- `captain-model` (docs/decisions.md). Nothing reads them after this release.

alter table courses
  add column if not exists lead_host_member_id uuid references members(id) on delete set null,
  add column if not exists tee_sheet_synced boolean not null default false;

update courses c
set lead_host_member_id = coalesce(c.lead_host_member_id, cm.captain_member_id),
    tee_sheet_synced = true
from communities cm
where cm.captain_venue_id = c.id;

-- The lead host is a host, approved at their venue.
insert into hosts (member_id, name, status, source)
select distinct c.lead_host_member_id,
       coalesce(nullif(trim(coalesce(m.first_name, '') || ' ' || coalesce(m.last_name, '')), ''), 'Host'),
       'active',
       'admin'
from courses c
join members m on m.id = c.lead_host_member_id
where c.lead_host_member_id is not null
on conflict (member_id) do nothing;

insert into host_venues (host_id, course_id, status, approved_at)
select h.id, c.id, 'approved', now()
from courses c
join hosts h on h.member_id = c.lead_host_member_id
where c.lead_host_member_id is not null
on conflict (host_id, course_id) do update set status = 'approved';

comment on column communities.captain_member_id is
  'Unused since the host model (2026-12-06). Kept so the Captain model can be restored (git tag captain-model).';
comment on column communities.captain_venue_id is
  'Unused since the host model (2026-12-06). Kept so the Captain model can be restored (git tag captain-model).';
comment on column courses.lead_host_member_id is
  'The venue''s lead host: default host of new events, slot 1 on the club''s tee sheet, warned about unconfirmed events.';
comment on column courses.tee_sheet_synced is
  'LinkUp keeps this club''s tee sheet (Admin → Tee Sheet). Admins, not the event''s host, are told of roster changes.';
