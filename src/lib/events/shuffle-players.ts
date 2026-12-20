// The Foursome Shuffle player list (Greg, 2026-12-15). On a multi-foursome day
// Greg pairs carts so people meet as many others as they can, in a spreadsheet
// (docs/foursome-shuffle/Foursome Shuffle.xlsx) whose Players block takes
// Name, Title, Company, LinkedIn, Email, Phone. Admin → Calendar → a date's
// "Shuffle sheet players" gives him those rows, to copy into Google Sheets or
// download, instead of typing them over from the club's sheet.
//
// Everyone on the day at a venue, once: each event's host and every member
// joined, late requests too (marked: they may not be confirmed yet), named
// guests by name only. In tee-time order, host first, then in sign-up order,
// so a foursome stays together. A member excluded from the day-after contact
// list is still here: this list is for the admin, not sent to anyone. Pure.

import { approvedGuests } from './guests'
import { csvCell, personName } from '@/lib/events/contact-list'

export interface ShuffleEvent {
  id: string
  course_id: string
  tee_time: string
  actual_tee_time: string | null
  host_member_id: string | null
}

export interface ShuffleRegistration {
  event_id: string
  member_id: string
  status: string
  awaiting_confirmation?: boolean | null
  guest_names?: string[] | null
  guests_requested?: number | null
  joined_at?: string | null
}

export interface ShuffleMember {
  id: string
  first_name: string | null
  last_name: string | null
  email: string | null
  phone: string | null
  title: string | null
  company: string | null
  linkedin: string | null
}

export interface ShufflePlayer {
  courseId: string
  teeTime: string
  name: string
  title: string
  company: string
  linkedin: string
  email: string
  phone: string
  host: boolean
  lateRequest: boolean
  guest: boolean
}

export const SHUFFLE_HEADERS = ['Name', 'Title', 'Company', 'LinkedIn', 'Email', 'Phone'] as const

const text = (v: string | null | undefined) => (v ?? '').trim()

/** The day's players, venue by venue, in tee-time order, each person once per venue. */
export function shufflePlayers(
  events: readonly ShuffleEvent[],
  registrations: readonly ShuffleRegistration[],
  members: readonly ShuffleMember[],
): ShufflePlayer[] {
  const memberOf = new Map(members.map(m => [m.id, m]))
  const teeOf = (e: ShuffleEvent) => (e.actual_tee_time ?? e.tee_time ?? '').slice(0, 5)
  const ordered = [...events].sort((a, b) => a.course_id.localeCompare(b.course_id) || teeOf(a).localeCompare(teeOf(b)))
  const seen = new Set<string>()
  const out: ShufflePlayer[] = []

  const addMember = (e: ShuffleEvent, memberId: string, host: boolean, lateRequest: boolean) => {
    const key = `${e.course_id} ${memberId}`
    if (seen.has(key)) return
    seen.add(key)
    const m = memberOf.get(memberId)
    const name = m ? `${personName(m.first_name)} ${personName(m.last_name)}`.trim() || text(m.email) : ''
    out.push({
      courseId: e.course_id,
      teeTime: teeOf(e),
      name: name || 'Unknown member',
      title: text(m?.title),
      company: text(m?.company),
      linkedin: text(m?.linkedin),
      email: text(m?.email),
      phone: text(m?.phone),
      host,
      lateRequest,
      guest: false,
    })
  }

  for (const e of ordered) {
    if (e.host_member_id) addMember(e, e.host_member_id, true, false)
    const regs = registrations
      .filter(r => r.event_id === e.id && r.status === 'joined')
      .sort((a, b) => (a.joined_at ?? '').localeCompare(b.joined_at ?? ''))
    for (const r of regs) {
      addMember(e, r.member_id, false, !!r.awaiting_confirmation)
      for (const g of approvedGuests(r)) {
        const name = g.trim().split(/\s+/).map(personName).join(' ')
        if (!name) continue
        out.push({ courseId: e.course_id, teeTime: teeOf(e), name, title: '', company: '', linkedin: '', email: '', phone: '', host: false, lateRequest: false, guest: true })
      }
    }
  }
  return out
}

const cells = (p: ShufflePlayer) => [p.name, p.title, p.company, p.linkedin, p.email, p.phone]

/**
 * Tab-separated rows, no header, for pasting into the sheet's first Name cell:
 * Google Sheets and Excel spread a tab-separated paste across the columns.
 * A tab or line break inside a value would split the row, so they become spaces,
 * and a value a spreadsheet would run as a formula gets an apostrophe.
 */
export function shuffleTsv(players: readonly ShufflePlayer[]): string {
  const clean = (v: string) => {
    const s = v.replace(/[\t\r\n]+/g, ' ').trim()
    return /^[=+\-@]/.test(s) ? `'${s}` : s
  }
  return players.map(p => cells(p).map(clean).join('\t')).join('\n')
}

/** The same rows as a CSV file, with the header row. */
export function shuffleCsv(players: readonly ShufflePlayer[]): string {
  return [SHUFFLE_HEADERS as readonly string[], ...players.map(cells)].map(r => r.map(csvCell).join(',')).join('\r\n') + '\r\n'
}
