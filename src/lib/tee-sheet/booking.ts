// Booking Greg's daily foursome at the synced club (Aviara) ahead of time.
// Pure, so it's tested (tee-sheet-booking.test.ts). The Chrome extension asks
// the app which days to book and how to choose a time, books them in the
// club's portal, and tells the app what it got; the app then puts each on the
// community calendar (src/lib/tee-sheet/booking-store.ts).
//
// Greg's rules (2026-12-17):
// - one foursome a day, booked as far ahead as the club allows (60 days);
// - every date after his latest reservation, up to the club's last open date,
//   so a day he doesn't sync is caught up the next; a date he already holds a
//   reservation on is skipped, and a gap before his latest reservation (one he
//   cancelled) is left alone;
// - 12:08, else 12:00, else 12:17, else any tee time from 12:00 to 12:35 with
//   four places free, else that date is skipped (and tried again next time, as
//   long as it's still after his latest reservation);
// - after the clocks go forward (Mar 14, 2027), 1:30 PM and nothing else
//   (Greg, 2026-12-17); a date without 1:30 free is skipped.

import type { SheetReservation } from './plan'

export interface BookingRule {
  /** 'HH:MM', best first. */
  prefer: string[]
  /** Any other tee time in this range ('HH:MM', inclusive), earliest first. */
  from: string
  to: string
}

/** Standard time (winter). */
export const WINTER_RULE: BookingRule = { prefer: ['12:08', '12:00', '12:17'], from: '12:00', to: '12:35' }
/** Daylight time (summer): 1:30 PM only. Null would mean summer dates aren't booked. */
export const SUMMER_RULE: BookingRule | null = { prefer: ['13:30'], from: '13:30', to: '13:30' }

/** The most dates one run may book: a backstop, not a rule (a normal day is one). */
export const MAX_DAYS_PER_RUN = 10

export interface BookingDay {
  /** 'YYYY-MM-DD' */
  date: string
  rule: BookingRule
}

export interface SkippedDay {
  date: string
  reason: string
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

function nextDate(date: string): string {
  const d = new Date(`${date}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + 1)
  return d.toISOString().slice(0, 10)
}

/** Whether the clocks have gone forward on that date at the venue (noon). */
export function isDaylightTime(date: string, timezone: string): boolean {
  const noonUtc = new Date(`${date}T20:00:00Z`)
  const name = new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'shortOffset' })
    .formatToParts(noonUtc)
    .find(p => p.type === 'timeZoneName')?.value ?? ''
  const jan = new Intl.DateTimeFormat('en-US', { timeZone: timezone, timeZoneName: 'shortOffset' })
    .formatToParts(new Date(`${date.slice(0, 4)}-01-15T20:00:00Z`))
    .find(p => p.type === 'timeZoneName')?.value ?? ''
  return name !== jan
}

export function ruleFor(date: string, timezone: string): BookingRule | null {
  return isDaylightTime(date, timezone) ? SUMMER_RULE : WINTER_RULE
}

/**
 * Which dates to book: every date after the latest reservation up to `lastOpen`
 * (the club's last bookable date), but never today or earlier, and none that
 * already holds a reservation. No reservations at all is no starting point,
 * so nothing is booked.
 */
export function daysToBook(input: {
  reservations: readonly Pick<SheetReservation, 'date'>[]
  lastOpen: string
  today: string
  timezone: string
}): { days: BookingDay[]; skipped: SkippedDay[] } {
  const { reservations, lastOpen, today, timezone } = input
  const days: BookingDay[] = []
  const skipped: SkippedDay[] = []
  if (!DATE_RE.test(lastOpen) || !DATE_RE.test(today) || !reservations.length) return { days, skipped }
  const held = new Set(reservations.map(r => r.date))
  const latest = [...held].sort().at(-1) as string
  let date = nextDate(latest > today ? latest : today)
  while (date <= lastOpen && days.length < MAX_DAYS_PER_RUN) {
    if (!held.has(date)) {
      const rule = ruleFor(date, timezone)
      if (rule) days.push({ date, rule })
      else skipped.push({ date, reason: 'summer tee times aren’t set yet' })
    }
    date = nextDate(date)
  }
  return { days, skipped }
}

export interface OfferedTime {
  /** 'HH:MM' */
  time: string
  /** Places free at that tee time. */
  players: number
}

/** The tee time to book under a rule, or null if none will do. Only a whole foursome counts. */
export function pickTeeTime(offered: readonly OfferedTime[], rule: BookingRule): string | null {
  const open = new Set(offered.filter(o => o.players >= 4).map(o => o.time))
  for (const t of rule.prefer) if (open.has(t)) return t
  return [...open].filter(t => t >= rule.from && t <= rule.to).sort()[0] ?? null
}

/** The club's "2027-02-13T12:08:00" as 'YYYY-MM-DD' and 'HH:MM'. */
export function parsePortalTime(text: string): { date: string; time: string } | null {
  const m = /^(\d{4}-\d{2}-\d{2})T(\d{2}:\d{2})(:\d{2})?$/.exec(text)
  return m ? { date: m[1] as string, time: m[2] as string } : null
}


/**
 * Reservations the calendar has fallen behind (Greg, 2026-12-17: Aviara held
 * rounds to Feb 13 while the calendar stopped at Feb 4): those dated after the
 * venue's last scheduled event, today or later, one per date. A date with two
 * reservations is Greg's to put on the calendar himself (`unclear`), since
 * which foursome is which can't be told.
 */
export function reservationsToCatchUp(
  reservations: readonly Pick<SheetReservation, 'confirmation' | 'date' | 'time'>[],
  lastEventDate: string | null,
  today: string,
): { add: BookedTeeTime[]; unclear: string[] } {
  const byDate = new Map<string, Pick<SheetReservation, 'confirmation' | 'date' | 'time'>[]>()
  for (const r of reservations) {
    if (r.date < today || (lastEventDate && r.date <= lastEventDate)) continue
    byDate.set(r.date, [...(byDate.get(r.date) ?? []), r])
  }
  const add: BookedTeeTime[] = []
  const unclear: string[] = []
  for (const [date, list] of [...byDate].sort(([a], [b]) => a.localeCompare(b))) {
    const only = list.length === 1 ? list[0] : undefined
    if (only) add.push({ date, time: only.time, confirmation: only.confirmation })
    else unclear.push(date)
  }
  return { add, unclear }
}

// ---- Putting a booking on the calendar --------------------------------------

export interface BookedTeeTime {
  date: string
  /** 'HH:MM' */
  time: string
  confirmation: string
}

export interface DayEvent {
  id: string
  tee_time: string
  actual_tee_time: string | null
  confirmed_with_course: boolean
}

export type EventStep =
  | { kind: 'create' }
  | { kind: 'confirm'; eventId: string; actualTeeTime: string | null }
  | { kind: 'already'; eventId: string }
  | { kind: 'leave'; reason: string }

const hhmm = (t: string | null) => (t ? t.slice(0, 5) : null)

/**
 * What to do on the calendar for a tee time just booked, given the venue's
 * scheduled events that day. One event: it's this round, so it's confirmed
 * with the course at the time booked. None: one is created. Several: Greg's to
 * sort out, unless one of them is already at that time.
 */
export function eventStep(booked: BookedTeeTime, events: readonly DayEvent[]): EventStep {
  const at = events.find(e => (hhmm(e.actual_tee_time) ?? hhmm(e.tee_time)) === booked.time)
  if (at && at.confirmed_with_course) return { kind: 'already', eventId: at.id }
  if (events.length === 0) return { kind: 'create' }
  const event = at ?? (events.length === 1 ? events[0] : undefined)
  if (!event) return { kind: 'leave', reason: `${events.length} events that day; none at ${booked.time}` }
  return { kind: 'confirm', eventId: event.id, actualTeeTime: hhmm(event.tee_time) === booked.time ? null : booked.time }
}
