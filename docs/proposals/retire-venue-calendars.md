# Retiring the GHL venue calendars

Plan, 2026-12-02. Last release of the community calendar plan ("switch off GHL
calendars"). Nothing here is done yet.

## Why they're still needed today

The community calendar has been live since 2026-11-28, so no new round makes a
GHL appointment. Three things still lean on the venue calendars:

1. **Old rounds still ahead.** Rows in `bookings` from before the switch keep
   their GHL appointment (`ghl_booking_id`). Most were moved onto calendar
   events (`bookings.event_id`), and those appointments are only leftovers. A
   row with no `event_id` is a round the calendar doesn't know about.
2. **Admin → Past bookings.** Add player, Move, Replace host and Delete write to
   or cancel GHL appointments. So do a member's own cancel, the invitation
   answer and the invite-expiry cron on an old booking.
3. **The calendar's off switch.** Admin → Calendar → Make it live, switched off,
   sends members back to /book, whose tee times come only from the venue
   calendars (free slots). Removing the calendars removes the way back.

## Steps

**Step 1: find the date (now).** Greg runs the read-only query below in the
Supabase SQL Editor on production. It gives, per venue, how many old rounds are
still ahead, how many aren't on the calendar, and the last date.

```sql
select c.name as venue,
       count(*) filter (where b.event_id is null)      as old_rounds_not_on_calendar,
       count(*) filter (where b.event_id is not null)  as old_rounds_on_calendar,
       count(*) filter (where b.ghl_booking_id is not null) as with_ghl_appointment,
       max(b.booking_date) filter (where b.event_id is null) as last_not_on_calendar,
       max(b.booking_date) as last_old_round
  from bookings b
  join courses c on c.id = b.course_id
 where b.booking_date >= current_date
   and b.status not in ('cancelled', 'waitlist')
 group by c.name
 order by last_old_round desc;
```

**Step 2: deal with any round not on the calendar.** For each row with no
`event_id`, Greg decides: add the players to the event on Admin → Calendar →
Players, or delete the booking. After that the calendar is the record of every
round ahead.

**Step 3: decide that the off switch is gone for good.** Once the venue
calendars are deleted, switching the calendar off would leave /book with no tee
times. Greg confirms the calendar stays on.

**Step 4: code release (on develop, then staging, then production).** It goes
out the day after the last old round. Changes:

- **Old booking flow:** take out /book's tee-time screens, `POST /api/bookings/create`,
  `/api/bookings/availability`, `/api/bookings/playing`,
  `/api/bookings/[id]/players` and `/api/courses/[id]/available-dates`. My bookings stays
  as history.
- **Make it live:** the switch, `calendarLive()` and every "if live" branch come out.
  The calendar is simply how booking works.
- **Admin → Past bookings:** read-only history. + New booking, + Add player, Move and
  Replace host go. Delete stops cancelling GHL appointments.
- **Course setup:** the GHL calendar picker, calendar creation in
  `PATCH /api/admin/courses/[id]`, `/api/admin/courses/[id]/slots`,
  `/api/admin/ghl/calendars` and Open days (`course_open_days`) on
  Admin → Courses all go.
- **Bookings webhook:** `/api/webhooks/ghl/bookings` and the GHL pipeline, but only if
  GHL no longer sends payment events for rounds. Check this first: all rounds
  are paid at the club since November.
- **Slot-release email and tee sheet:** drop the fallback to GHL free slots and
  `venue-hosts.ts`.
- **Database:** columns (`courses.ghl_calendar_id`, `ghl_calendar_user_id`) are left
  in place; nothing reads them. Drop them in a later migration if wanted.
- **Docs:** CLAUDE.md, HANDOVER §3.1 ("GHL no longer decides tee times"),
  decisions.md and code-map.

**Step 5: delete the calendars in GHL (Greg, after step 4 is live).** Settings →
Calendars: the venue calendars ("LinkUp @ Aviara" and the others). Done last,
so nothing live is still calling them. Also switch off any GHL workflow
triggered by those calendars' appointments.

## Risks

- A round not moved onto the calendar loses its GHL appointment and reminder
  history. Step 2 makes sure there are none.
- Payment events: if any GHL workflow still posts to the bookings webhook,
  removing it drops them. Check before removing.
