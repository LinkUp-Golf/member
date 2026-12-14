// "Add to calendar" links on the round emails (Greg, 2026-12-12).
//
// The booking confirmations and the reminders carry a row of links under the
// button: Google, Outlook, Office 365 and Apple. Google and the two Outlooks
// take the event in the link itself, so a tap opens their "new event" screen
// filled in. Apple (and Outlook on a desktop, and anything else) needs an .ics
// file; an email can't attach one to a batch send, so the link points at
// /api/email/calendar, which builds the file from a signed token carrying the
// event. Signed so the route can't be used to serve any calendar file anyone
// cares to write under our name.
//
// Pure apart from the signing key, which callers pass in, so it's all tested
// (calendar-links.test.ts).

import { createHmac, timingSafeEqual } from 'crypto'
import { fromZonedTime } from 'date-fns-tz'
import { FALLBACK_ROUND_DURATION_MINUTES } from '@/lib/constants'

/** One round, as a calendar sees it. Times are UTC instants. */
export interface CalendarEntry {
  /** Stable id for the round, so adding it twice updates rather than duplicates (where the calendar honours it). */
  uid: string
  title: string
  start: string // ISO, UTC
  end: string   // ISO, UTC
  location?: string
  description?: string
}

/** Where the .ics link points. Public, in middleware's PUBLIC_ROUTES. */
export const CALENDAR_FILE_PATH = '/api/email/calendar'

/**
 * A round at a venue: tee time at the venue's own clock, for the length of a
 * round. Date 'YYYY-MM-DD', tee time 'HH:MM' or 'HH:MM:SS'.
 */
export function roundCalendarEntry(r: {
  uid: string
  venue: string
  date: string
  teeTime: string
  timezone: string
  address?: string | null
  durationMins?: number | null
  description?: string
}): CalendarEntry {
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?/.exec(r.teeTime.trim())
  const time = m ? `${(m[1] ?? '0').padStart(2, '0')}:${m[2]}:${m[3] ?? '00'}` : '00:00:00'
  const start = fromZonedTime(`${r.date.slice(0, 10)}T${time}`, r.timezone)
  const mins = r.durationMins && r.durationMins > 0 ? r.durationMins : FALLBACK_ROUND_DURATION_MINUTES
  const end = new Date(start.getTime() + mins * 60 * 1000)
  const location = [r.venue, r.address].filter(s => s && s.trim()).join(', ')
  return {
    uid: r.uid,
    title: `Golf at ${r.venue}`,
    start: start.toISOString(),
    end: end.toISOString(),
    location: location || undefined,
    description: r.description ?? 'Booked through LinkUp Golf. Please arrive 30 minutes early for warm up and introductions.',
  }
}

/** A query string with spaces as %20: Outlook shows a '+' literally. */
function query(params: Record<string, string | undefined>): string {
  return Object.entries(params)
    .filter(([, v]) => v)
    .map(([k, v]) => `${k}=${encodeURIComponent(v as string)}`)
    .join('&')
}

/** 20261212T153000Z */
function compactUtc(iso: string): string {
  return new Date(iso).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
}

/** 2026-12-12T15:30:00Z — what Outlook's compose link reads. */
function isoUtc(iso: string): string {
  return new Date(iso).toISOString().replace(/\.\d{3}/, '')
}

export function googleCalendarUrl(e: CalendarEntry): string {
  const q = query({
    action: 'TEMPLATE',
    text: e.title,
    dates: `${compactUtc(e.start)}/${compactUtc(e.end)}`,
    details: e.description,
    location: e.location,
  })
  return `https://calendar.google.com/calendar/render?${q}`
}

/**
 * Outlook on the web. `host` is outlook.live.com for personal accounts
 * (Outlook.com, Hotmail) and outlook.office.com for work and school accounts
 * (Microsoft 365) — the two don't route to each other, hence two links.
 */
export function outlookCalendarUrl(e: CalendarEntry, host: 'outlook.live.com' | 'outlook.office.com' = 'outlook.live.com'): string {
  const q = query({
    path: '/calendar/action/compose',
    rru: 'addevent',
    subject: e.title,
    startdt: isoUtc(e.start),
    enddt: isoUtc(e.end),
    body: e.description,
    location: e.location,
  })
  return `https://${host}/calendar/0/action/compose?${q}`
}

/** RFC 5545 TEXT: backslash, semicolon, comma and newline escaped. */
function icsText(value: string): string {
  return value
    .replace(/\\/g, '\\\\')
    .replace(/;/g, '\\;')
    .replace(/,/g, '\\,')
    .replace(/\r?\n/g, '\\n')
}

/** Lines longer than 75 octets are folded: CRLF then a space. */
function fold(line: string): string {
  const bytes = Buffer.from(line, 'utf8')
  if (bytes.length <= 75) return line
  const parts: string[] = []
  let current = ''
  let size = 0
  for (const ch of line) {
    const n = Buffer.byteLength(ch, 'utf8')
    const limit = parts.length === 0 ? 75 : 74 // continuation lines start with a space
    if (size + n > limit) {
      parts.push(current)
      current = ''
      size = 0
    }
    current += ch
    size += n
  }
  parts.push(current)
  return parts.join('\r\n ')
}

/** The .ics file for one round. */
export function icsFile(e: CalendarEntry, now: Date = new Date()): string {
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//LinkUp Golf//Rounds//EN',
    'CALSCALE:GREGORIAN',
    'METHOD:PUBLISH',
    'BEGIN:VEVENT',
    `UID:${icsText(e.uid)}@linkup.golf`,
    `DTSTAMP:${compactUtc(now.toISOString())}`,
    `DTSTART:${compactUtc(e.start)}`,
    `DTEND:${compactUtc(e.end)}`,
    `SUMMARY:${icsText(e.title)}`,
    ...(e.location ? [`LOCATION:${icsText(e.location)}`] : []),
    ...(e.description ? [`DESCRIPTION:${icsText(e.description)}`] : []),
    'END:VEVENT',
    'END:VCALENDAR',
  ]
  return lines.map(fold).join('\r\n') + '\r\n'
}

// ---- The signed token behind the .ics link ---------------------------------

const MAX_FIELD = 300

function sign(body: string, key: string): string {
  return createHmac('sha256', key).update(`calendar:${body}`).digest('base64url')
}

/** '' when there's no key: the caller then leaves the Apple link out. */
export function calendarToken(e: CalendarEntry, key: string): string {
  if (!key) return ''
  const body = Buffer.from(JSON.stringify({
    u: e.uid, t: e.title, s: e.start, e: e.end, l: e.location ?? '', d: e.description ?? '',
  }), 'utf8').toString('base64url')
  return `${body}.${sign(body, key)}`
}

/** The entry a token carries, or null if it's not one we signed. */
export function verifyCalendarToken(token: string | null | undefined, key: string): CalendarEntry | null {
  if (!token || !key) return null
  const dot = token.lastIndexOf('.')
  if (dot < 1) return null
  const body = token.slice(0, dot)
  const given = Buffer.from(token.slice(dot + 1))
  const expected = Buffer.from(sign(body, key))
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  try {
    const raw = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'))
    const str = (v: unknown) => (typeof v === 'string' ? v.slice(0, MAX_FIELD) : '')
    const entry: CalendarEntry = {
      uid: str(raw.u),
      title: str(raw.t),
      start: str(raw.s),
      end: str(raw.e),
      location: str(raw.l) || undefined,
      description: str(raw.d) || undefined,
    }
    if (!entry.uid || !entry.title || isNaN(Date.parse(entry.start)) || isNaN(Date.parse(entry.end))) return null
    return entry
  } catch {
    return null
  }
}

/** The key the token is signed with: the unsubscribe secret, falling back the same way. */
export function calendarSigningKey(): string {
  return process.env.EMAIL_UNSUBSCRIBE_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || ''
}

export interface CalendarLink {
  label: string
  url: string
}

/** The links under the button, in the order shown. `appUrl` has no trailing slash. */
export function calendarLinks(e: CalendarEntry, appUrl: string, key: string): CalendarLink[] {
  const token = calendarToken(e, key)
  return [
    { label: 'Google', url: googleCalendarUrl(e) },
    { label: 'Outlook', url: outlookCalendarUrl(e, 'outlook.live.com') },
    { label: 'Office 365', url: outlookCalendarUrl(e, 'outlook.office.com') },
    ...(token ? [{ label: 'Apple', url: `${appUrl}${CALENDAR_FILE_PATH}?t=${encodeURIComponent(token)}` }] : []),
  ]
}
