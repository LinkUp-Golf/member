// Emailing everyone playing on a day (Greg, 2026-12-03): Admin → Calendar's
// "Email all players" on a date heading, for a rain delay, a course closure, a
// tee time change. The admin writes it (from a starting draft) and sends it in
// one click. Who it goes to and the drafts are here, pure and tested; the send
// is POST /api/calendar/manage/day-email.
//
// Who: each event's host and every member signed up (`joined`, a late request
// still to confirm included — they think they're playing). The waitlist only
// when the admin ticks it. Named guests have no address and are listed as not
// emailed: the member who brought them passes it on.

import { formatTeeTime } from '@/lib/utils'

export interface DayEmailEvent {
  id: string
  course_id: string
  event_date: string
  tee_time: string
  actual_tee_time: string | null
  host_member_id: string | null
  status: string
}

export interface DayEmailRegistration {
  event_id: string
  member_id: string
  status: string
  guest_names: string[] | null
}

export interface DayEmailAudience {
  /** Everyone emailed, each once. */
  memberIds: string[]
  /** Of those, the ones only on a waitlist (only when included). */
  waitlistedIds: string[]
  /** Waitlisted members left out because the admin didn't include them. */
  waitlistLeftOut: number
  /** Named guests: on the tee sheet, no address. */
  guestNames: string[]
}

/** Copied on every send, whoever sends it (Greg, 2026-12-03). */
export const DAY_EMAIL_ALWAYS_COPY = ['greg@linkup.golf'] as const

/**
 * The addresses a send goes to: the players', the always-copied ones and any
 * extra (the sending admin's copy), each once whatever its case.
 */
export function dayEmailAddresses(players: readonly string[], extra: readonly string[] = []): string[] {
  const seen = new Set<string>()
  const out: string[] = []
  for (const a of [...players, ...DAY_EMAIL_ALWAYS_COPY, ...extra]) {
    const key = a.trim().toLowerCase()
    if (!key || seen.has(key)) continue
    seen.add(key)
    out.push(a.trim())
  }
  return out
}

export const SUBJECT_MAX = 150
export const MESSAGE_MAX = 5000

/** The events a day's email is about: not cancelled, on that date, at the venues asked for (all if none). */
export function dayEvents<E extends DayEmailEvent>(events: readonly E[], date: string, courseIds: readonly string[] = []): E[] {
  return events.filter(e => e.event_date === date && e.status !== 'cancelled' && (courseIds.length === 0 || courseIds.includes(e.course_id)))
}

export function dayEmailAudience(
  events: readonly DayEmailEvent[],
  registrations: readonly DayEmailRegistration[],
  includeWaitlist: boolean,
): DayEmailAudience {
  const ids = new Set(events.map(e => e.id))
  const playing = new Set<string>()
  events.forEach(e => { if (e.host_member_id) playing.add(e.host_member_id) })
  const regs = registrations.filter(r => ids.has(r.event_id))
  const guestNames: string[] = []
  regs.forEach(r => {
    if (r.status !== 'joined') return
    playing.add(r.member_id)
    ;(r.guest_names ?? []).map(g => g.trim()).filter(Boolean).forEach(g => guestNames.push(g))
  })
  // Waitlisted on one event and playing in another is playing.
  const waiting = [...new Set(regs.filter(r => r.status === 'waitlisted' && !playing.has(r.member_id)).map(r => r.member_id))]
  return {
    memberIds: [...playing, ...(includeWaitlist ? waiting : [])],
    waitlistedIds: includeWaitlist ? waiting : [],
    waitlistLeftOut: includeWaitlist ? 0 : waiting.length,
    guestNames,
  }
}

export function longDate(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
}

export type DraftKind = 'rain_delay' | 'course_closed' | 'tee_time_change' | 'cart_path_only' | 'blank'

export const DRAFT_KINDS: { kind: DraftKind; label: string }[] = [
  { kind: 'rain_delay', label: 'Rain delay' },
  { kind: 'course_closed', label: 'Course closed' },
  { kind: 'tee_time_change', label: 'Tee time change' },
  // Cart Path Only: Greg's wording, 2026-12-03. The ___ are the hole numbers.
  { kind: 'cart_path_only', label: 'CPO' },
  { kind: 'blank', label: 'Blank' },
]

/** "Park Hyatt Aviara" or "Aviara and Torrey Pines". */
function venueList(venues: readonly string[]): string {
  const v = [...new Set(venues.filter(Boolean))]
  if (v.length <= 1) return v[0] ?? 'the course'
  return `${v.slice(0, -1).join(', ')} and ${v.at(-1)}`
}

/**
 * A starting draft for the admin to edit. Times are the day's tee times as
 * they stand (the actual one where confirmed).
 */
export function draftDayEmail(
  kind: DraftKind,
  date: string,
  venues: readonly string[],
  teeTimes: readonly string[],
): { subject: string; message: string } {
  const where = venueList(venues)
  const when = longDate(date)
  const times = [...new Set(teeTimes.filter(Boolean))].sort().map(t => formatTeeTime(t).toUpperCase())
  const timeText = times.length === 0 ? '' : times.length === 1 ? ` (tee time ${times[0]})` : ` (tee times ${times.join(', ')})`
  switch (kind) {
    case 'rain_delay':
      return {
        subject: `Rain delay: ${where}, ${when}`,
        message: `Hi everyone,\n\nWith the weather forecast, there's a delay at ${where} on ${when}${timeText}.\n\n[What to expect / new start time]\n\nWe'll let you know as soon as we hear more from the course.\n\nSee you out there,\nThe LinkUp Golf team`,
      }
    case 'course_closed':
      return {
        subject: `Course closed: ${where}, ${when}`,
        message: `Hi everyone,\n\n${where} has let us know the course is closed on ${when}, so this round${timeText} won't go ahead.\n\nThere's nothing to pay and no cancellation fee. You'll find other dates on the calendar in the app.\n\nSorry for the change,\nThe LinkUp Golf team`,
      }
    case 'tee_time_change':
      return {
        subject: `New tee time: ${where}, ${when}`,
        message: `Hi everyone,\n\nYour tee time at ${where} on ${when} has changed${times.length ? ` from ${times.join(', ')}` : ''} to [NEW TIME].\n\nIf the new time doesn't work for you, you can cancel free in the app.\n\nSee you out there,\nThe LinkUp Golf team`,
      }
    case 'cart_path_only':
      return {
        subject: `Cart path only: ${where}, ${when}`,
        message: 'Hi Everyone,\n\nThe course informed us that holes ___, ___, and ___ will be cart path only today. Based on this, you have the option to cancel without penalty. Please confirm if you would like to cancel or play.\n\nHope to see you on the first tee!',
      }
    default:
      return { subject: `About your round at ${where}, ${when}`, message: 'Hi everyone,\n\n\n\nThe LinkUp Golf team' }
  }
}

/** The first problem with what the admin wrote, or null. */
export function dayEmailProblem(subject: string, message: string): string | null {
  if (!subject.trim()) return 'Add a subject.'
  if (subject.length > SUBJECT_MAX) return `Keep the subject under ${SUBJECT_MAX} characters.`
  if (!message.trim()) return 'Write the message.'
  if (message.length > MESSAGE_MAX) return `Keep the message under ${MESSAGE_MAX} characters.`
  if (/\[(?:what to expect|new start time|new time)[^\]]*\]/i.test(message)) return 'Fill in the part in [brackets] first.'
  if (/_{3,}/.test(message)) return 'Fill in the blanks (___) first.'
  return null
}

/** A push has room for a line or two: the message's first paragraph after the greeting. */
export function pushBody(message: string, max = 160): string {
  const paras = message.split(/\n\s*\n/).map(p => p.replace(/\s+/g, ' ').trim()).filter(Boolean)
  const greeting = paras[0] ?? ''
  const first = (paras.length > 1 && /^(hi|hello|dear)\b/i.test(greeting) && greeting.length < 40 ? paras[1] : greeting) ?? ''
  return first.length > max ? `${first.slice(0, max - 1).trimEnd()}…` : first
}
