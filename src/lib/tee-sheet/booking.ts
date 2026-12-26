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
//   reservation on is skipped;
// - every sync (Greg, 2026-12-26: members cancel at Aviara all the time), the
//   earlier dates with nothing on the calendar are tried again too
//   (`openDays`), so a tee time that opens up later is taken;
// - a date whose event was cancelled on the calendar is never booked again:
//   he gave it up on purpose;
// - 12:08, else 12:00, else 12:17, else any tee time from 12:00 to 12:35 with
//   four places free, else that date is skipped (and tried again next time, as
//   long as it's still after his latest reservation);
// - after the clocks go forward (Mar 14, 2027), 1:30 PM and nothing else
//   (Greg, 2026-12-17); a date without 1:30 free is skipped.
//
// Group days (Greg, 2026-12-18): about twice a month, usually a Friday, four
// foursomes at consecutive tee times. The dates are Greg's list on Admin → Tee
// Sheet. On one, the daily foursome is one of the four. The first tee time is
// 12:00 or 12:08 in winter (earlier ones cost more), anywhere from 1 PM to
// 2 PM in summer. Four in a row not free: as many in a row as are, and Greg is
// told; later runs add the ones next to them as they come free.

import type { SheetReservation } from './plan'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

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

/** A group day's foursomes, and when its first tee time may be. */
export interface GroupRule {
  foursomes: number
  /** 'HH:MM', inclusive: the first tee time of the block. */
  firstFrom: string
  firstTo: string
}

export const GROUP_FOURSOMES = 4
export const WINTER_GROUP: GroupRule = { foursomes: GROUP_FOURSOMES, firstFrom: '12:00', firstTo: '12:08' }
export const SUMMER_GROUP: GroupRule = { foursomes: GROUP_FOURSOMES, firstFrom: '13:00', firstTo: '14:00' }

/** Aviara's tee times are 8 or 9 minutes apart; further than this is not the next one. */
export const NEXT_TEE_TIME_MINUTES = 10

/** The most group dates Greg may list. */
export const MAX_GROUP_DAYS = 60

export function groupRuleFor(date: string, timezone: string): GroupRule {
  return isDaylightTime(date, timezone) ? SUMMER_GROUP : WINTER_GROUP
}

/** Greg's list as typed: real dates only, each once, in order. Null if any isn't a date. */
export function parseGroupDays(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.length > MAX_GROUP_DAYS) return null
  const out = new Set<string>()
  for (const v of value) {
    if (typeof v !== 'string' || !DATE_RE.test(v)) return null
    const d = new Date(`${v}T00:00:00Z`)
    if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v) return null
    out.add(v)
  }
  return [...out].sort()
}

/** The most dates one run may book: a backstop, not a rule (a normal day is one). */
export const MAX_DAYS_PER_RUN = 10

/**
 * How many days ahead an empty date may still be booked. The club is told of
 * open places 72 hours before a round, so one booked nearer than this would be
 * held with nobody on it and the club not told.
 */
export const OPEN_DAY_MIN_AHEAD = 4

export interface BookingDay {
  /** 'YYYY-MM-DD' */
  date: string
  rule: BookingRule
  /** A group day: book a block of foursomes instead (`rule` is then unused). */
  group?: GroupRule & {
    /** Greg's tee times already held that date ('HH:MM'). */
    held: string[]
  }
}

export interface SkippedDay {
  date: string
  reason: string
}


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
 * so nothing is booked. A group date (`groupDays`) from tomorrow to `lastOpen`
 * is booked whenever it holds fewer than its foursomes, before or after the
 * latest reservation, and never as a single foursome. Dates in `cancelled` (an
 * event cancelled on the calendar) are left alone, group dates included.
 */
export function daysToBook(input: {
  reservations: readonly (Pick<SheetReservation, 'date'> & Partial<Pick<SheetReservation, 'time'>>)[]
  lastOpen: string
  today: string
  timezone: string
  groupDays?: readonly string[]
  cancelled?: readonly string[]
}): { days: BookingDay[]; skipped: SkippedDay[] } {
  const { reservations, lastOpen, today, timezone } = input
  const days: BookingDay[] = []
  const skipped: SkippedDay[] = []
  if (!DATE_RE.test(lastOpen) || !DATE_RE.test(today) || !reservations.length) return { days, skipped }
  const held = new Set(reservations.map(r => r.date))
  const groups = new Set(input.groupDays ?? [])
  const cancelled = new Set(input.cancelled ?? [])
  for (const date of [...groups].sort()) {
    if (date <= today || date > lastOpen || cancelled.has(date) || days.length >= MAX_DAYS_PER_RUN) continue
    const times = reservations.filter(r => r.date === date).map(r => r.time ?? '').filter(Boolean).sort()
    const rule = groupRuleFor(date, timezone)
    if (times.length < rule.foursomes) days.push({ date, rule: ruleFor(date, timezone) ?? WINTER_RULE, group: { ...rule, held: times } })
  }
  const latest = [...held].sort().at(-1) as string
  let date = nextDate(latest > today ? latest : today)
  while (date <= lastOpen && days.length < MAX_DAYS_PER_RUN) {
    if (!held.has(date) && !groups.has(date) && !cancelled.has(date)) {
      const rule = ruleFor(date, timezone)
      if (rule) days.push({ date, rule })
      else skipped.push({ date, reason: 'summer tee times aren’t set yet' })
    }
    date = nextDate(date)
  }
  return { days, skipped }
}

/**
 * The dates before the latest reservation with nothing on them, tried at every
 * sync: no reservation on the club's sheet, no event on the calendar (scheduled
 * or cancelled), not a group date (daysToBook has those), and at least
 * OPEN_DAY_MIN_AHEAD days off. The dates after it are daysToBook's.
 */
export function openDays(input: {
  reservations: readonly Pick<SheetReservation, 'date'>[]
  /** Dates with any event at the venue, whatever its status. */
  eventDates: readonly string[]
  lastOpen: string
  today: string
  timezone: string
  groupDays?: readonly string[]
}): BookingDay[] {
  const { reservations, lastOpen, today, timezone } = input
  if (!DATE_RE.test(lastOpen) || !DATE_RE.test(today) || !reservations.length) return []
  const taken = new Set([...reservations.map(r => r.date), ...input.eventDates, ...(input.groupDays ?? [])])
  const latest = reservations.map(r => r.date).sort().at(-1) as string
  const days: BookingDay[] = []
  let date = today
  for (let n = 0; n < OPEN_DAY_MIN_AHEAD; n++) date = nextDate(date)
  for (; date < latest && date <= lastOpen; date = nextDate(date)) {
    const rule = ruleFor(date, timezone)
    if (rule && !taken.has(date)) days.push({ date, rule })
  }
  return days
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

const minutes = (t: string) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3, 5))

export interface GroupPick {
  /** The block: held and new tee times, in order. */
  block: string[]
  /** The tee times in it to book now. */
  add: string[]
}

/**
 * The tee times to book on a group day: a block of consecutive tee times (each
 * within NEXT_TEE_TIME_MINUTES of the last) whose first is in the rule's
 * window, made of tee times free for a foursome and those Greg holds, holding
 * every one he holds, at most `foursomes` long. The longest wins, then the one
 * with more already held, then the earliest. Null if none will do. The
 * extension's copy (background.js) must match.
 */
export function pickGroupTimes(offered: readonly OfferedTime[], group: GroupRule & { held: readonly string[] }): GroupPick | null {
  const held = new Set(group.held)
  const usable = [...new Set([...offered.filter(o => o.players >= 4).map(o => o.time), ...held])].sort()
  let best: string[] | null = null
  const score = (b: string[]) => [b.length, b.filter(t => held.has(t)).length, -minutes(b[0] as string)]
  const better = (a: string[], b: string[]) => {
    const [x, y] = [score(a), score(b)]
    for (let i = 0; i < x.length; i++) if ((x[i] as number) !== (y[i] as number)) return (x[i] as number) > (y[i] as number)
    return false
  }
  usable.forEach((first, i) => {
    if (first < group.firstFrom || first > group.firstTo) return
    const block = [first]
    for (let j = i + 1; j < usable.length && block.length < group.foursomes; j++) {
      const t = usable[j] as string
      if (minutes(t) - minutes(block[block.length - 1] as string) > NEXT_TEE_TIME_MINUTES) break
      block.push(t)
    }
    if ([...held].some(t => !block.includes(t))) return
    if (!best || better(block, best)) best = block
  })
  if (!best) return null
  const chosen = best as string[]
  const add = chosen.filter(t => !held.has(t))
  return add.length ? { block: chosen, add } : null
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
  groupDays: readonly string[] = [],
): { add: BookedTeeTime[]; unclear: string[] } {
  const byDate = new Map<string, Pick<SheetReservation, 'confirmation' | 'date' | 'time'>[]>()
  for (const r of reservations) {
    if (r.date < today || (lastEventDate && r.date <= lastEventDate)) continue
    byDate.set(r.date, [...(byDate.get(r.date) ?? []), r])
  }
  const add: BookedTeeTime[] = []
  const unclear: string[] = []
  for (const [date, list] of [...byDate].sort(([a], [b]) => a.localeCompare(b))) {
    // On a group date, several are expected: each tee time is its own event.
    if (list.length > 1 && groupDays.includes(date)) {
      for (const r of [...list].sort((a, b) => a.time.localeCompare(b.time))) add.push({ date, time: r.time, confirmation: r.confirmation })
      continue
    }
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
  /** A date that had nothing free before (`openDays`). */
  openedUp?: boolean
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
 * sort out, unless one of them is already at that time. On a group date
 * (`group`, the day's booked tee times) each tee time is its own event.
 */
export function eventStep(booked: BookedTeeTime, events: readonly DayEvent[], group?: { times: readonly string[] }): EventStep {
  const timeOf = (e: DayEvent) => hhmm(e.actual_tee_time) ?? hhmm(e.tee_time)
  const at = events.find(e => timeOf(e) === booked.time)
  if (at && at.confirmed_with_course) return { kind: 'already', eventId: at.id }
  // A group day has an event per tee time: the one at this time, else one not
  // yet confirmed that isn't at another of the day's tee times, else a new one.
  if (group) {
    const free = at ?? events.find(e => !e.confirmed_with_course && !group.times.includes(timeOf(e) ?? ''))
    if (!free) return { kind: 'create' }
    return { kind: 'confirm', eventId: free.id, actualTeeTime: hhmm(free.tee_time) === booked.time ? null : booked.time }
  }
  if (events.length === 0) return { kind: 'create' }
  const event = at ?? (events.length === 1 ? events[0] : undefined)
  if (!event) return { kind: 'leave', reason: `${events.length} events that day; none at ${booked.time}` }
  return { kind: 'confirm', eventId: event.id, actualTeeTime: hhmm(event.tee_time) === booked.time ? null : booked.time }
}
