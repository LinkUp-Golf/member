// The repeating-series tool: one request ("every day from Jan 20 to Mar 13 at
// 12:08, one foursome, $X, hosted by Greg") becomes one event per date. Pure,
// so it's tested; the route that writes the rows comes with the screens.
//
// Each generated event is its own row afterwards, edited or deleted on its own
// — a day Greg takes off, or one Jim hosts, doesn't touch the rest.
//
// The Aviara schedule (Greg, 2026-11-28), from 2027-01-20 — nothing earlier:
//   2027-01-20 → 2027-03-13  12:08 PM, one foursome a day
//   2027-03-14 → 2027-11-01   1:30 PM, one foursome a day
// is two series (AVIARA_SERIES_2027).

import { isNightTeeTime } from './input'

export interface SeriesRequest {
  courseId: string
  /** 'YYYY-MM-DD', inclusive. */
  startDate: string
  endDate: string
  /** ISO weekdays, 1 = Monday … 7 = Sunday. Empty = every day. */
  weekdays?: readonly number[]
  /** 'HH:MM' or 'HH:MM:SS' */
  teeTime: string
  foursomes: number
  price: number | null
  hostMemberId: string | null
  /** Events on or before this date start confirmed with the course. */
  confirmedUntil?: string | null
}

export interface PlannedEvent {
  course_id: string
  event_date: string
  tee_time: string
  foursomes: number
  price: number | null
  host_member_id: string | null
  confirmed_with_course: boolean
}

/** The most dates one request may generate — about two years of daily events. */
export const MAX_SERIES_EVENTS = 731

export type SeriesProblem = 'bad_dates' | 'end_before_start' | 'too_long' | 'bad_tee_time' | 'night_tee_time' | 'bad_foursomes' | 'bad_price'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/

function utcDate(date: string): Date {
  return new Date(`${date}T00:00:00Z`)
}

/** ISO weekday of 'YYYY-MM-DD': 1 = Monday … 7 = Sunday. */
export function isoWeekday(date: string): number {
  const d = utcDate(date).getUTCDay()
  return d === 0 ? 7 : d
}

/** Every date from start to end inclusive on the chosen weekdays. */
export function seriesDates(startDate: string, endDate: string, weekdays: readonly number[] = []): string[] {
  const out: string[] = []
  const end = utcDate(endDate).getTime()
  for (let d = utcDate(startDate); d.getTime() <= end; d.setUTCDate(d.getUTCDate() + 1)) {
    const date = d.toISOString().slice(0, 10)
    if (weekdays.length === 0 || weekdays.includes(isoWeekday(date))) out.push(date)
    if (out.length > MAX_SERIES_EVENTS) break
  }
  return out
}

export function seriesProblem(req: SeriesRequest): SeriesProblem | null {
  if (!DATE_RE.test(req.startDate) || !DATE_RE.test(req.endDate)) return 'bad_dates'
  if (Number.isNaN(utcDate(req.startDate).getTime()) || Number.isNaN(utcDate(req.endDate).getTime())) return 'bad_dates'
  if (req.endDate < req.startDate) return 'end_before_start'
  if (!TIME_RE.test(req.teeTime)) return 'bad_tee_time'
  if (isNightTeeTime(req.teeTime)) return 'night_tee_time'
  if (!Number.isInteger(req.foursomes) || req.foursomes < 1 || req.foursomes > 20) return 'bad_foursomes'
  if (req.price !== null && (!Number.isFinite(req.price) || req.price < 0)) return 'bad_price'
  if (seriesDates(req.startDate, req.endDate, req.weekdays).length > MAX_SERIES_EVENTS) return 'too_long'
  return null
}

function hhmmss(time: string): string {
  return time.length === 5 ? `${time}:00` : time
}

/**
 * The events a request creates. A date that already has an event at this
 * venue and tee time (`existing`, as 'YYYY-MM-DD HH:MM:SS') is skipped, so
 * running the same request twice adds nothing.
 */
export function planSeries(req: SeriesRequest, existing: ReadonlySet<string> = new Set()): PlannedEvent[] {
  if (seriesProblem(req)) return []
  const teeTime = hhmmss(req.teeTime)
  return seriesDates(req.startDate, req.endDate, req.weekdays)
    .filter(date => !existing.has(`${date} ${teeTime}`))
    .map(date => ({
      course_id: req.courseId,
      event_date: date,
      tee_time: teeTime,
      foursomes: req.foursomes,
      price: req.price,
      host_member_id: req.hostMemberId,
      confirmed_with_course: !!req.confirmedUntil && date <= req.confirmedUntil,
    }))
}

/** Greg's Aviara schedule for 2027, as two series. Price and host are filled in when it's run. */
export const AVIARA_SERIES_2027 = [
  { startDate: '2027-01-20', endDate: '2027-03-13', teeTime: '12:08', foursomes: 1 },
  { startDate: '2027-03-14', endDate: '2027-11-01', teeTime: '13:30', foursomes: 1 },
] as const
