// The app's side of the daily booking (rules: ./booking.ts). Server-only
// (service role). Which dates to book, and, once the extension has booked
// them, an event on the calendar for each: the day's event confirmed with the
// course at the time booked, or a new one. Greg is emailed what happened.

import type { createAdminClient } from '@/lib/supabase-server'
import { notifyAdmins, kept } from '@/lib/notify'
import { NotificationTemplates } from '@/lib/push'
import { noticeDate, noticeTime } from '@/lib/events/notices'
import { noticeEdited } from '@/lib/events/notify'
import { eventChanges, isMaterialChange, type EventRow } from '@/lib/events/rules'
import { logger } from '@/lib/logger'
import { loadSheetVenue, type SheetVenue } from './load'
import { venueNow, type SheetReservation } from './plan'
import { daysToBook, eventStep, reservationsToCatchUp, type BookedTeeTime, type BookingDay, type SkippedDay } from './booking'

type AdminClient = ReturnType<typeof createAdminClient>

async function venueOrThrow(admin: AdminClient): Promise<SheetVenue> {
  const venue = await loadSheetVenue(admin)
  if (!venue) throw new Error('No venue has its tee sheet synced (Admin → Courses).')
  return venue
}

export function bookingDays(
  venue: SheetVenue,
  reservations: readonly SheetReservation[],
  lastOpen: string,
  now: Date = new Date(),
): { days: BookingDay[]; skipped: SkippedDay[] } {
  return daysToBook({ reservations, lastOpen, today: venueNow(now, venue.timezone).date, timezone: venue.timezone })
}

/**
 * Which dates to book. First, the calendar is brought up to the club's sheet:
 * every reservation after the venue's last event gets one (and Greg an email),
 * so dates booked before the daily booking existed, or by hand, are on it too.
 */
export async function loadBookingDays(admin: AdminClient, reservations: readonly SheetReservation[], lastOpen: string) {
  const venue = await venueOrThrow(admin)
  await catchUpCalendar(admin, venue, reservations)
  return bookingDays(venue, reservations, lastOpen)
}

async function catchUpCalendar(admin: AdminClient, venue: SheetVenue, reservations: readonly SheetReservation[]): Promise<void> {
  const { data, error } = await admin
    .from('events')
    .select('event_date')
    .eq('course_id', venue.id)
    .eq('status', 'scheduled')
    .order('event_date', { ascending: false })
    .limit(1)
    .maybeSingle()
  // Unreadable is not "no events": nothing is added.
  if (error) {
    logger.error('tee sheet booking: last event unreadable', { action: 'tee_sheet.catch_up', errorMessage: error.message })
    return
  }
  const { add, unclear } = reservationsToCatchUp(reservations, (data?.event_date as string | undefined) ?? null, venueNow(new Date(), venue.timezone).date)
  const lines: string[] = []
  for (const b of add) lines.push(await onCalendar(admin, venue, b, true))
  for (const date of unclear) lines.push(`${day(date)}: several reservations on Aviara's sheet and no event. Please add the events on Admin → Calendar.`)
  if (lines.length) void kept(notifyAdmins(NotificationTemplates.teeSheetEventsAddedForAdmins(add.length, lines)))
}

/** A date the extension tried and couldn't book, with its reason in words. */
export interface MissedDay {
  date: string
  reason: string
}

const day = (date: string) => noticeDate(date)
const at = (b: BookedTeeTime) => `${noticeDate(b.date)}, ${noticeTime(b.time)}`

/** The latest event at the venue's price, so a new one matches the series. */
async function usualPrice(admin: AdminClient, venueId: string): Promise<number | null> {
  const { data } = await admin
    .from('events')
    .select('price')
    .eq('course_id', venueId)
    .eq('status', 'scheduled')
    .not('price', 'is', null)
    .order('event_date', { ascending: false })
    .limit(1)
    .maybeSingle()
  return data?.price === null || data?.price === undefined ? null : Number(data.price)
}

/** Puts one booking on the calendar; a line for Greg's email. Never throws. */
async function onCalendar(admin: AdminClient, venue: SheetVenue, booked: BookedTeeTime, onSheetAlready = false): Promise<string> {
  const head = `${at(booked)}: ${onSheetAlready ? 'on Aviara’s sheet' : 'booked'} (confirmation ${booked.confirmation})`
  try {
    const { data: events, error } = await admin
      .from('events')
      .select('*')
      .eq('course_id', venue.id)
      .eq('event_date', booked.date)
      .eq('status', 'scheduled')
    if (error) throw new Error(error.message)
    const rows = (events ?? []) as EventRow[]
    const step = eventStep(booked, rows)
    const now = new Date().toISOString()

    if (step.kind === 'already') return `${head}; already on the calendar.`
    if (step.kind === 'leave') return `${head}; not put on the calendar: ${step.reason}. Please sort it out on Admin → Calendar.`
    if (step.kind === 'create') {
      const { error: insertError } = await admin.from('events').insert({
        course_id: venue.id,
        event_date: booked.date,
        tee_time: `${booked.time}:00`,
        foursomes: 1,
        price: await usualPrice(admin, venue.id),
        host_member_id: venue.leadHostId,
        confirmed_with_course: true,
        confirmed_at: now,
        confirmed_by: venue.leadHostId,
        created_by: venue.leadHostId,
      })
      if (insertError) throw new Error(insertError.message)
      return `${head}; event created on the calendar.`
    }

    const before = rows.find(e => e.id === step.eventId) as EventRow
    const update: Record<string, unknown> = {
      confirmed_with_course: true,
      // Already confirmed by someone: who and when stay.
      ...(before.confirmed_with_course ? {} : { confirmed_at: now, confirmed_by: venue.leadHostId }),
      ...(step.actualTeeTime ? { actual_tee_time: `${step.actualTeeTime}:00` } : {}),
    }
    const after = { ...before, ...update } as EventRow
    const changes = eventChanges(before, after)
    if (isMaterialChange(changes)) update.changed_at = now
    const { data: saved, error: updateError } = await admin.from('events').update(update).eq('id', before.id).select('*').single()
    if (updateError) throw new Error(updateError.message)
    // Anyone already signed up hears of it as from Admin → Calendar.
    void noticeEdited(admin, saved as EventRow, changes, !before.confirmed_with_course)
    return `${head}; the day's event confirmed with the course${step.actualTeeTime ? ` at ${noticeTime(step.actualTeeTime)}` : ''}.`
  } catch (err) {
    logger.error('tee sheet booking: calendar step failed', {
      action: 'tee_sheet.booking',
      errorMessage: err instanceof Error ? err.message : String(err),
    })
    return `${head}; it could not be put on the calendar. Please add it on Admin → Calendar.`
  }
}

/**
 * What the extension booked and missed. Each booking goes on the calendar,
 * and Greg is emailed one line per date. Returns those lines.
 */
export async function recordBookings(
  admin: AdminClient,
  booked: readonly BookedTeeTime[],
  missed: readonly MissedDay[],
): Promise<string[]> {
  const venue = await venueOrThrow(admin)
  const lines: string[] = []
  for (const b of booked) lines.push(await onCalendar(admin, venue, b))
  for (const m of missed) lines.push(`${day(m.date)}: not booked: ${m.reason}.`)
  if (lines.length) void kept(notifyAdmins(NotificationTemplates.teeTimesBookedForAdmins(booked.length, lines)))
  return lines
}
