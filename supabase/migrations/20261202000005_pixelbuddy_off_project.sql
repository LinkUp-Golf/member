-- PixelBuddy Solutions is off the LinkUp project (Greg, 2026-12-02): its people
-- get no notification of any kind from the app from now on.
--
-- Two accounts, both still is_admin although already suspended / cancelled:
-- jared.labtic@ and fritz.dumdum@pixelbuddysolutions.com. Admin notifications
-- (notifyAdmins, sendEmailToAdmins, the AI visibility report) go to every
-- is_admin row whatever its membership status, so they kept arriving.
--
--   1. is_admin cleared: off every admin push and email, and no admin access.
--   2. Their addresses suppressed: no email of any kind (member broadcasts
--      included) even if a row is ever reinstated. Lifting it is deleting the
--      row, as for any suppression.
--   3. Their push subscriptions deleted: no push to any device they used.
--
-- Matched on the company domain so a third address there is covered too.

update members
   set is_admin = false
 where lower(email) like '%@pixelbuddysolutions.com'
   and is_admin;

insert into email_suppressions (email, reason, detail)
select distinct lower(trim(email)), 'unsubscribed',
       'PixelBuddy Solutions removed from the LinkUp project (Greg, 2026-12-02)'
  from members
 where lower(email) like '%@pixelbuddysolutions.com'
on conflict (email) do update
   set reason = excluded.reason,
       detail = excluded.detail;

delete from push_subscriptions
 where user_id in (
   select id from members where lower(email) like '%@pixelbuddysolutions.com'
 );
