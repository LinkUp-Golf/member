// The day-after contact list (Greg, 2026-12-02): the morning after a round on
// the community calendar, everyone who played gets one email with the name,
// title, organization, LinkedIn and email of everyone who played, in the email
// and as a CSV attachment.
//
// It waits until the next morning so an admin can first take no-shows off the
// event's Players list (Admin → Calendar → edit → Players), which is a silent
// removal. Whoever is still on the list then is who played.
//
// One list per venue-day, however many foursomes or events it was — the same
// grouping as "Who's playing" (day-players.ts), since on a multi-foursome day
// the pairings are only made the evening before. Pure, so it's tested.

import { approvedGuests } from './guests'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { escapeHtml, safeUrl } from '@/lib/email/template'
import { titleCaseName } from '@/lib/utils'

/** Local hour at the venue, the day after the round, from which it is sent. */
export const CONTACT_LIST_SEND_HOUR = 9

/** Wording for the email (Greg). */
export const CONTACT_LIST_MESSAGE =
  'Thanks for playing yesterday! Here is the contact information of each person who played yesterday.'

/** At the bottom of every booking confirmation email (Greg, 2026-12-02). */
export const CONTACT_LIST_NOTICE =
  'LinkUp Golf sends the contact information of each player at each event to all the people who played in that event. Let us know if you would like us to exclude you from both the contact list and the email distribution.'

export const CONTACT_LIST_SUBJECT = 'Contact information of the players from yesterday'

export interface ContactPerson {
  /** Member id; null for a non-member guest, who has no row and gets no email. */
  memberId: string | null
  firstName: string
  lastName: string
  title: string
  organization: string
  linkedin: string
  email: string
}

export interface ContactEvent {
  id: string
  course_id: string
  event_date: string
  host_member_id: string | null
}

export interface ContactRegistration {
  event_id: string
  member_id: string
  status: string
  awaiting_confirmation?: boolean | null
  guest_names?: string[] | null
  guests_requested?: number | null
}

export interface ContactGroup {
  courseId: string
  date: string
  eventIds: string[]
  /** Members who played, once each: hosts, and everyone still on the list. */
  memberIds: string[]
  /** Named non-member guests they brought (no contact details held). */
  guestNames: string[]
}

/**
 * A first or last name as it should read: "JAMES" or "james" → "James".
 * A name with its own mixed case ("McBride") is left as it is.
 */
export function personName(value: string | null | undefined): string {
  const v = (value ?? '').trim().replace(/\s+/g, ' ')
  if (!v) return ''
  const shouting = v === v.toUpperCase() && v !== v.toLowerCase()
  return titleCaseName(shouting ? v.toLowerCase() : v)
}

/** The calendar day after `date` (YYYY-MM-DD). */
export function nextDay(date: string): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + 864e5).toISOString().slice(0, 10)
}

/** The venue's local hour (0–23) at `now`. */
function hourAtVenue(timezone: string, now: Date): number {
  const h = new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', hourCycle: 'h23' }).format(now)
  return Number(h) % 24
}

/**
 * Whether a round on `eventDate` is due its contact list: from the send hour
 * the next day at the venue, and only that day — a list missed for a day stays
 * unsent rather than arriving saying "yesterday" about last week.
 */
export function contactListDue(eventDate: string, timezone: string, now: Date = new Date()): boolean {
  return todayAtVenue(timezone, now) === nextDay(eventDate) && hourAtVenue(timezone, now) >= CONTACT_LIST_SEND_HOUR
}

/**
 * Who played at each venue on each day: the host and every member still
 * joined. A waitlisted or cancelled place (a no-show the admin removed) is
 * out, and so is a late request nobody confirmed with the club.
 */
export function contactGroups(
  events: readonly ContactEvent[],
  registrations: readonly ContactRegistration[],
): ContactGroup[] {
  const groups = new Map<string, ContactGroup & { members: Set<string> }>()
  const eventsById = new Map(events.map(e => [e.id, e]))
  const groupOf = (e: ContactEvent) => {
    const key = `${e.course_id} ${e.event_date}`
    let g = groups.get(key)
    if (!g) {
      g = { courseId: e.course_id, date: e.event_date, eventIds: [], memberIds: [], guestNames: [], members: new Set() }
      groups.set(key, g)
    }
    return g
  }
  for (const e of events) {
    const g = groupOf(e)
    g.eventIds.push(e.id)
    if (e.host_member_id) g.members.add(e.host_member_id)
  }
  for (const r of registrations) {
    const e = eventsById.get(r.event_id)
    if (!e || r.status !== 'joined' || r.awaiting_confirmation) continue
    const g = groupOf(e)
    g.members.add(r.member_id)
    for (const name of approvedGuests(r)) if (name.trim()) g.guestNames.push(name.trim())
  }
  return Array.from(groups.values()).map(({ members, ...g }) => ({ ...g, memberIds: Array.from(members) }))
}

/**
 * The details a player is missing, in the list's own words. Admins are told at
 * sign-up so they can be added in time (Greg, 2026-12-02); whatever is still
 * missing the day after is a blank cell.
 */
export function missingContactFields(p: ContactPerson): string[] {
  const fields: [keyof ContactPerson, string][] = [
    ['firstName', 'first name'],
    ['lastName', 'last name'],
    ['title', 'title'],
    ['organization', 'organization'],
    ['linkedin', 'LinkedIn profile URL'],
    ['email', 'email'],
  ]
  return fields.filter(([key]) => !String(p[key] ?? '').trim()).map(([, label]) => label)
}

/** A list is worth sending only where there's someone else on it. */
export function worthSending(people: readonly ContactPerson[]): boolean {
  return people.length >= 2 && people.some(p => p.memberId && p.email)
}

/** By last name, then first. */
export function sortPeople(people: readonly ContactPerson[]): ContactPerson[] {
  const key = (p: ContactPerson) => `${p.lastName} ${p.firstName}`.trim().toLowerCase()
  return [...people].sort((a, b) => key(a).localeCompare(key(b)))
}

/** A guest named on a sign-up: first word as the first name, the rest as the last. */
export function guestPerson(name: string): ContactPerson {
  const [first = '', ...rest] = name.trim().split(/\s+/)
  return { memberId: null, firstName: personName(first), lastName: personName(rest.join(' ')), title: '', organization: '', linkedin: '', email: '' }
}

export const CSV_HEADERS = ['First name', 'Last name', 'Title', 'Organization', 'LinkedIn profile URL', 'Email'] as const

const row = (p: ContactPerson) => [p.firstName, p.lastName, p.title, p.organization, p.linkedin, p.email]

/**
 * One CSV cell. Quoted where it has to be, and a cell that a spreadsheet would
 * run as a formula (=, +, -, @) is prefixed with an apostrophe: the values are
 * members' own profile text.
 */
export function csvCell(value: string): string {
  const v = /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v
}

/** The attachment: a header row and one row per person, CRLF as Excel expects. */
export function contactCsv(people: readonly ContactPerson[]): string {
  return [CSV_HEADERS as readonly string[], ...people.map(row)].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n'
}

/** The attachment's name, e.g. "LinkUp players - Park Hyatt Aviara - 2026-12-01.csv". */
export function contactCsvFilename(venueName: string, date: string): string {
  const venue = venueName.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim()
  return `LinkUp players - ${venue || 'round'} - ${date}.csv`
}

/** The list as it reads in the email, one block per person. */
export function contactListHtml(people: readonly ContactPerson[]): string {
  const FONT = "'Lexend Deca',-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"
  return people
    .map(p => {
      const name = escapeHtml(`${p.firstName} ${p.lastName}`.trim())
      const role = escapeHtml([p.title, p.organization].filter(Boolean).join(', '))
      const linkedin = p.linkedin ? safeUrl(/^https?:\/\//i.test(p.linkedin) ? p.linkedin : `https://${p.linkedin}`) : ''
      const links = [
        p.email ? `<a href="mailto:${escapeHtml(p.email)}" style="color:#002669;">${escapeHtml(p.email)}</a>` : '',
        linkedin && linkedin !== '#' ? `<a href="${linkedin}" style="color:#002669;">LinkedIn</a>` : '',
      ].filter(Boolean)
      return `<tr><td style="font-family:${FONT};font-size:14px;line-height:21px;color:#555355;padding:0 0 14px 0;">
  <strong>${name}</strong>${role ? `<br />${role}` : ''}${links.length ? `<br />${links.join(' &middot; ')}` : ''}
</td></tr>`
    })
    .join('\n')
}

/** The same list for the plain-text part. */
export function contactListText(people: readonly ContactPerson[]): string {
  return people
    .map(p =>
      [
        `${p.firstName} ${p.lastName}`.trim(),
        [p.title, p.organization].filter(Boolean).join(', '),
        p.email,
        p.linkedin,
      ]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n')
}
