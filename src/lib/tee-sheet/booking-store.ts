// The app's side of the daily booking (rules: ./booking.ts). Server-only
// (service role). Greg's group days (Admin → Tee Sheet). Which dates to book, and, once the extension has booked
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
import { daysToBook, eventStep, openDays, parseGroupDays, reservationsToCatchUp, type BookedTeeTime, type BookingDay, type SkippedDay } from './booking'

type AdminClient = ReturnType<typeof createAdminClient>

/** Greg's group days (four foursomes), edited on Admin → Tee Sheet. */
export const GROUP_DAYS_KEY = 'tee_sheet_group_days'

/** Unreadable throws: a group day must never be booked as a single foursome by mistake. */
export async function loadGroupDays(admin: AdminClient): Promise<string[]> {
  const { data, error } = await admin.from('app_settings').select('value').eq('key', GROUP_DAYS_KEY).maybeSingle()
  if (error) throw new Error(error.message)
  return parseGroupDays((data?.value as { dates?: unknown } | null)?.dates ?? []) ?? []
}

export async function saveGroupDays(admin: AdminClient, dates: readonly string[], memberId: string): Promise<void> {
  const { error } = await admin.from('app_settings').upsert({
    key: GROUP_DAYS_KEY,
    value: { dates },
    updated_at: new Date().toISOString(),
    updated_by: memberId,
  })
  if (error) throw new Error(error.message)
}

async function venueOrThrow(admin: AdminClient): Promise<SheetVenue> {
  const venue = await loadSheetVenue(admin)
  if (!venue) throw new Error('No venue has its tee sheet synced (Admin → Courses).')
  return venue
}

/** The venue's events from today to `lastOpen`. Unreadable throws: an empty answer would read as every date being free to book. */
async function eventsAhead(admin: AdminClient, venue: SheetVenue, today: string, lastOpen: string): Promise<{ event_date: string; status: string }[]> {
  const { data, error } = await admin
    .from('events')
    .select('event_date, status')
    .eq('course_id', venue.id)
    .gte('event_date', today)
    .lte('event_date', lastOpen)
  if (error) throw new Error(error.message)
  return (data ?? []) as { event_date: string; status: string }[]
}

/**
 * Which dates to book. First, the calendar is brought up to the club's sheet:
 * every reservation after the venue's last event gets one (and Greg an email),
 * so dates booked before the daily booking existed, or by hand, are on it too.
 * `open` is the earlier dates with nothing on them, to look at again.
 */
export async function loadBookingDays(
  admin: AdminClient,
  reservations: readonly SheetReservation[],
  lastOpen: string,
): Promise<{ days: BookingDay[]; skipped: SkippedDay[]; open: BookingDay[] }> {
  const venue = await venueOrThrow(admin)
  const groupDays = await loadGroupDays(admin)
  await catchUpCalendar(admin, venue, reservations, groupDays)
  const today = venueNow(new Date(), venue.timezone).date
  const events = await eventsAhead(admin, venue, today, lastOpen)
  const shared = { reservations, lastOpen, today, timezone: venue.timezone, groupDays }
  return {
    ...daysToBook({ ...shared, cancelled: events.filter(e => e.status === 'cancelled').map(e => e.event_date) }),
    open: openDays({ ...shared, eventDates: events.map(e => e.event_date) }),
  }
}

async function catchUpCalendar(admin: AdminClient, venue: SheetVenue, reservations: readonly SheetReservation[], groupDays: readonly string[]): Promise<void> {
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
  const { add, unclear } = reservationsToCatchUp(reservations, (data?.event_date as string | undefined) ?? null, venueNow(new Date(), venue.timezone).date, groupDays)
  const lines: string[] = []
  for (const b of add) lines.push(await onCalendar(admin, venue, b, true, groupTimes(add, groupDays, b.date)))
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

/**
 * On a group date (listed, or with several of these bookings), the day's tee
 * times among them; otherwise undefined.
 */
function groupTimes(booked: readonly BookedTeeTime[], groupDays: readonly string[], date: string): { times: string[] } | undefined {
  const times = booked.filter(b => b.date === date).map(b => b.time)
  return groupDays.includes(date) || times.length > 1 ? { times } : undefined
}

/** Puts one booking on the calendar; a line for Greg's email. Never throws. */
async function onCalendar(
  admin: AdminClient,
  venue: SheetVenue,
  booked: BookedTeeTime,
  onSheetAlready = false,
  group?: { times: string[] },
): Promise<string> {
  const head = `${at(booked)}: ${onSheetAlready ? 'on Aviara’s sheet' : booked.openedUp ? 'opened up, and booked' : 'booked'} (confirmation ${booked.confirmation})`
  try {
    const { data: events, error } = await admin
      .from('events')
      .select('*')
      .eq('course_id', venue.id)
      .eq('event_date', booked.date)
      .eq('status', 'scheduled')
    if (error) throw new Error(error.message)
    const rows = (events ?? []) as EventRow[]
    const step = eventStep(booked, rows, group)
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
  // Unreadable: a date with several bookings is still a group date.
  const groupDays = await loadGroupDays(admin).catch(() => [] as string[])
  const lines: string[] = []
  for (const b of booked) lines.push(await onCalendar(admin, venue, b, false, groupTimes(booked, groupDays, b.date)))
  for (const m of missed) lines.push(`${day(m.date)}: not booked: ${m.reason}.`)
  if (lines.length) void kept(notifyAdmins(NotificationTemplates.teeTimesBookedForAdmins(booked.length, lines)))
  return lines
}
