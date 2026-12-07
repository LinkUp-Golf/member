-- Orange County and Riverside (Greg, 2026-12-06), the next communities.
-- Members carry member-active-oc / member-active-riverside, hosts host-oc /
-- host-riverside (src/lib/ghl/tags.ts). The slugs must match
-- COMMUNITY_MEMBER_TAGS and HOST_COMMUNITY_TAGS there.
--
-- Added hidden from members (active = false): they have no venues or events
-- yet. Admin → Communities → "Show to members" when they do. Additive, and safe
-- to run twice.

insert into communities (name, slug, timezone, membership_tag, active)
select 'Orange County', 'orange-county', 'America/Los_Angeles', 'member-active-oc', false
where not exists (select 1 from communities where slug = 'orange-county');

insert into communities (name, slug, timezone, membership_tag, active)
select 'Riverside', 'riverside', 'America/Los_Angeles', 'member-active-riverside', false
where not exists (select 1 from communities where slug = 'riverside');
