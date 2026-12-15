// What the event forms send, checked before anything is written. Pure, so it's
// tested. Used by the event management routes (src/app/api/calendar/manage).

import { FOURSOME } from './rules'

export interface EventInput {
  course_id: string
  event_date: string
  tee_time: string
  foursomes: number
  price: number | null
  host_member_id: string | null
  notes: string | null
}

export interface EventPatch {
  course_id?: string
  event_date?: string
  tee_time?: string
  actual_tee_time?: string | null
  foursomes?: number
  price?: number | null
  host_member_id?: string | null
  notes?: string | null
  confirmed_with_course?: boolean
}

export type Parsed<T> = { ok: true; value: T } | { ok: false; error: string }

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(:[0-5]\d)?$/

export function parseTime(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const m = TIME_RE.exec(value.trim())
  return m ? `${m[1]}:${m[2]}:00` : null
}

/**
 * Golf isn't played at night: a tee time from 9 PM to before 5 AM is a typo,
 * almost always AM for PM (Greg, 2026-12-14: a Dec 17 Aviara event saved as
 * 12:08 AM broke the tee sheet sync). `time` as parseTime returns it.
 */
export const EARLIEST_TEE_HOUR = 5
export const LATEST_TEE_HOUR = 21
export const NIGHT_TEE_TIME_ERROR = 'Tee times must be between 5:00 AM and 9:00 PM. Did you mean PM?'

export function isNightTeeTime(time: string): boolean {
  const hour = Number(time.slice(0, 2))
  return hour < EARLIEST_TEE_HOUR || hour >= LATEST_TEE_HOUR
}

function parseDate(value: unknown): string | null {
  if (typeof value !== 'string' || !DATE_RE.test(value)) return null
  return Number.isNaN(Date.parse(`${value}T00:00:00Z`)) ? null : value
}

function parsePrice(value: unknown): number | null | undefined {
  if (value === null || value === '' || value === undefined) return null
  const n = typeof value === 'string' ? Number(value) : value
  if (typeof n !== 'number' || !Number.isFinite(n) || n < 0 || n > 100000) return undefined
  return Math.round(n * 100) / 100
}

function parseFoursomes(value: unknown): number | null {
  const n = typeof value === 'string' ? Number(value) : value
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 20 ? n : null
}

function parseOptionalId(value: unknown): string | null | undefined {
  if (value === null || value === '' || value === undefined) return null
  return typeof value === 'string' && UUID_RE.test(value) ? value : undefined
}

function parseNotes(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim().slice(0, 1000) : null
}

export function parseEventInput(body: Record<string, unknown>): Parsed<EventInput> {
  if (typeof body.course_id !== 'string' || !UUID_RE.test(body.course_id)) return { ok: false, error: 'Pick a venue.' }
  const event_date = parseDate(body.event_date)
  if (!event_date) return { ok: false, error: 'Pick a date.' }
  const tee_time = parseTime(body.tee_time)
  if (!tee_time) return { ok: false, error: 'Enter a tee time.' }
  if (isNightTeeTime(tee_time)) return { ok: false, error: NIGHT_TEE_TIME_ERROR }
  const foursomes = parseFoursomes(body.foursomes)
  if (!foursomes) return { ok: false, error: 'Foursomes must be a whole number from 1 to 20.' }
  const price = parsePrice(body.price)
  if (price === undefined) return { ok: false, error: 'Enter the price as a number, or leave it blank.' }
  const host_member_id = parseOptionalId(body.host_member_id)
  if (host_member_id === undefined) return { ok: false, error: 'Pick the host from the list.' }
  return {
    ok: true,
    value: { course_id: body.course_id, event_date, tee_time, foursomes, price, host_member_id, notes: parseNotes(body.notes) },
  }
}

/** Only the fields present are changed. */
export function parseEventPatch(body: Record<string, unknown>): Parsed<EventPatch> {
  const out: EventPatch = {}
  if ('course_id' in body) {
    if (typeof body.course_id !== 'string' || !UUID_RE.test(body.course_id)) return { ok: false, error: 'Pick a venue.' }
    out.course_id = body.course_id
  }
  if ('event_date' in body) {
    const d = parseDate(body.event_date)
    if (!d) return { ok: false, error: 'Pick a date.' }
    out.event_date = d
  }
  if ('tee_time' in body) {
    const t = parseTime(body.tee_time)
    if (!t) return { ok: false, error: 'Enter a tee time.' }
    if (isNightTeeTime(t)) return { ok: false, error: NIGHT_TEE_TIME_ERROR }
    out.tee_time = t
  }
  if ('actual_tee_time' in body) {
    if (body.actual_tee_time === null || body.actual_tee_time === '') out.actual_tee_time = null
    else {
      const t = parseTime(body.actual_tee_time)
      if (!t) return { ok: false, error: 'Enter the actual tee time.' }
      if (isNightTeeTime(t)) return { ok: false, error: NIGHT_TEE_TIME_ERROR }
      out.actual_tee_time = t
    }
  }
  if ('foursomes' in body) {
    const f = parseFoursomes(body.foursomes)
    if (!f) return { ok: false, error: 'Foursomes must be a whole number from 1 to 20.' }
    out.foursomes = f
  }
  if ('price' in body) {
    const p = parsePrice(body.price)
    if (p === undefined) return { ok: false, error: 'Enter the price as a number, or leave it blank.' }
    out.price = p
  }
  if ('host_member_id' in body) {
    const h = parseOptionalId(body.host_member_id)
    if (h === undefined) return { ok: false, error: 'Pick the host from the list.' }
    out.host_member_id = h
  }
  if ('notes' in body) out.notes = parseNotes(body.notes)
  if ('confirmed_with_course' in body) out.confirmed_with_course = body.confirmed_with_course === true
  return { ok: true, value: out }
}

/**
 * Whether more slots at a venue on a day would exceed its daily player cap
 * (courses.max_players_per_day). `existingSlots` is the slots already posted
 * there that day, excluding the event being edited.
 */
export function exceedsDailyCap(existingSlots: number, foursomes: number, cap: number): boolean {
  return existingSlots + foursomes * FOURSOME > cap
}

/**
 * Whether saving an edit has to pass the daily cap: only when it adds slots to
 * a day — a new date or venue, or more foursomes. The edit screen sends every
 * field on every save, so checking whenever `foursomes` was sent refused any
 * save on a day already past the cap, even one changing nothing (2026-12-15:
 * Aviara's Dec 18 holds 4 foursomes against a cap of 15, and Greg couldn't
 * save any of its events).
 */
export function editNeedsCapCheck(
  before: { event_date: string; course_id: string; foursomes: number },
  after: { event_date: string; course_id: string; foursomes: number },
): boolean {
  return after.event_date !== before.event_date || after.course_id !== before.course_id || after.foursomes > before.foursomes
}
