-- A member who asked to be left out of the day-after contact list (Greg,
-- 2026-12-02): not listed, and not sent it. Set by an admin on Admin → Members.
-- Additive.

alter table members add column if not exists contact_list_excluded boolean not null default false;
