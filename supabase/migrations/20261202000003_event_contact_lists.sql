-- The day-after contact list (Greg, 2026-12-02): the morning after a round,
-- everyone who played is emailed everyone's contact details. Marks the events
-- whose list has gone out, claimed before sending so it goes once.
-- Additive. /api/cron/event-contact-lists; rules in src/lib/events/contact-list.ts.

alter table events add column if not exists contact_list_sent_at timestamptz;
