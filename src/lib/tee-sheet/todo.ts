// The tee sheet to-do list: what has to change on the Captain venue's own tee
// sheet. Pure, so it's tested.
//
// Greg copies every sign-up onto Aviara's tee sheet by hand (2026-11-29: two
// were missed). The list is the difference between who the calendar says is
// playing and who has been marked entered, worked out afresh each time. A log
// of changes would be only as good as every place that remembered to write to
// it; a difference can't miss one.
//
//   * The Captain is always slot 1 on the club's sheet, so is never listed
//     there as the host. When somebody else hosts, the Captain still books it
//     and the list holds "Tell the club that Jim is hosting" instead.
//   * A late request isn't listed until it's confirmed, nor a waitlist place.
//   * Past days and completed events are never listed.

import { titleCaseName } from '@/lib/utils'
import { effectiveTeeTime } from '@/lib/events/rules'

export interface SheetEvent {
  id: string
  event_date: string
  tee_time: string
  actual_tee_time: string | null
  foursomes: number
  host_member_id: string | null
  status: 'scheduled' | 'cancelled' | 'completed'
}

export interface SheetRegistration {
  event_id: string
  member_id: string
  guests: number
  guest_names: string[]
}

export interface SheetEntry {
  event_id: string
  person_key: string
  name: string
  event_date: string
  tee_time: string
}

export type ItemAction = 'add' | 'remove' | 'move' | 'tell_host' | 'tell_no_host'

export interface SheetItem {
  /** Identifies exactly this change; a list that has moved on no longer holds it. */
  id: string
  action: ItemAction
  key: string
  name: string
  text: string
}

export interface SheetGroup {
  event_id: string
  date: string
  /** 'HH:MM' */
  time: string
  slots: number
  items: SheetItem[]
  /** Already on the club's sheet, and meant to be. */
  entered: { key: string; name: string }[]
}

/** "Cisneros, Felix", as the club's sheet takes it; an email where there's no name. */
export function sheetName(first?: string | null, last?: string | null, email?: string | null): string {
  const f = titleCaseName((first ?? '').trim())
  const l = titleCaseName((last ?? '').trim())
  if (f && l) return `${l}, ${f}`
  return l || f || (email ?? '').trim() || 'Member'
}

/** A guest's name, typed first name first, the same way round. */
export function guestSheetName(name: string): string {
  const clean = titleCaseName(name.trim())
  if (!clean || clean.includes(',')) return clean
  const at = clean.lastIndexOf(' ')
  return at < 0 ? clean : `${clean.slice(at + 1)}, ${clean.slice(0, at)}`
}

const hhmm = (t: string) => t.slice(0, 5)

/** Everyone who should be on the sheet for an event, the host note included. */
export function expectedOnSheet(
  event: SheetEvent,
  registrations: readonly SheetRegistration[],
  nameOf: (memberId: string) => string,
  captainId: string | null,
): { key: string; name: string }[] {
  if (event.status !== 'scheduled') return []
  const out: { key: string; name: string }[] = []
  if (event.host_member_id && captainId && event.host_member_id !== captainId) {
    out.push({ key: `host:${event.host_member_id}`, name: nameOf(event.host_member_id) })
  }
  for (const r of registrations) {
    if (r.event_id !== event.id || r.member_id === event.host_member_id) continue
    out.push({ key: `m:${r.member_id}`, name: nameOf(r.member_id) })
    const count = Math.max(r.guests, 0)
    const seen = new Map<string, number>()
    for (let i = 0; i < count; i++) {
      const typed = (r.guest_names[i] ?? '').trim()
      const label = typed || 'guest'
      const n = (seen.get(label.toLowerCase()) ?? 0) + 1
      seen.set(label.toLowerCase(), n)
      out.push({
        key: `g:${r.member_id}:${label.toLowerCase()}${n > 1 ? `#${n}` : ''}`,
        name: typed ? guestSheetName(typed) : `Guest of ${nameOf(r.member_id)}`,
      })
    }
  }
  return out
}

const isHostKey = (key: string) => key.startsWith('host:')

function item(eventId: string, action: ItemAction, key: string, name: string, text: string, at = ''): SheetItem {
  return { id: [eventId, action, key, at].filter(Boolean).join('|'), action, key, name, text }
}

/**
 * The list, by tee time, earliest first. `entries` are the live ones (not yet
 * taken off), including those of events no longer at the venue.
 */
export function teeSheetGroups(input: {
  events: readonly SheetEvent[]
  registrations: readonly SheetRegistration[]
  entries: readonly SheetEntry[]
  nameOf: (memberId: string) => string
  captainId: string | null
  /** 'YYYY-MM-DD' at the venue. */
  today: string
}): SheetGroup[] {
  const groups: SheetGroup[] = []
  const entriesBy = new Map<string, SheetEntry[]>()
  for (const e of input.entries) entriesBy.set(e.event_id, [...(entriesBy.get(e.event_id) ?? []), e])
  const regsBy = new Map<string, SheetRegistration[]>()
  for (const r of input.registrations) regsBy.set(r.event_id, [...(regsBy.get(r.event_id) ?? []), r])

  for (const event of input.events) {
    const entries = entriesBy.get(event.id) ?? []
    entriesBy.delete(event.id)
    if (event.event_date < input.today || event.status === 'completed') continue

    const date = event.event_date
    const time = hhmm(effectiveTeeTime(event))
    const expected = expectedOnSheet(event, regsBy.get(event.id) ?? [], input.nameOf, input.captainId)
    const wanted = new Set(expected.map(p => p.key))
    const have = new Map(entries.map(e => [e.person_key, e]))
    const items: SheetItem[] = []

    for (const e of entries) {
      if (!wanted.has(e.person_key)) items.push(removal(event.id, e, event.status === 'cancelled'))
    }
    const moved = entries.filter(e => wanted.has(e.person_key) && (e.event_date !== date || hhmm(e.tee_time) !== time))
    if (moved[0]) {
      items.push(item(
        event.id, 'move', 'move', '',
        `Move ${moved.length === 1 ? 'this booking' : `this booking (${moved.length} entries)`} from ${moved[0].event_date} ${hhmm(moved[0].tee_time)} to ${date} ${time}`,
        `${date} ${time}`,
      ))
    }
    for (const p of expected) {
      if (have.has(p.key)) continue
      items.push(isHostKey(p.key)
        ? item(event.id, 'tell_host', p.key, p.name, `Tell the club that ${p.name} is hosting`)
        : item(event.id, 'add', p.key, p.name, `Add ${p.name}`))
    }
    const entered = expected.filter(p => have.has(p.key))
    if (items.length || entered.length) {
      groups.push({ event_id: event.id, date, time, slots: Math.max(1, event.foursomes) * 4, items, entered })
    }
  }

  // Still on the sheet, for an event deleted or moved to another venue.
  for (const [eventId, entries] of entriesBy) {
    const first = entries[0]
    if (!first || first.event_date < input.today) continue
    groups.push({
      event_id: eventId,
      date: first.event_date,
      time: hhmm(first.tee_time),
      slots: 0,
      items: entries.map(e => removal(eventId, e, true)),
      entered: [],
    })
  }

  return groups.sort((a, b) => a.date.localeCompare(b.date) || a.time.localeCompare(b.time))
}

function removal(eventId: string, e: SheetEntry, gone: boolean): SheetItem {
  const why = gone ? ' (this event is no longer on the calendar)' : ''
  return isHostKey(e.person_key)
    ? item(eventId, 'tell_no_host', e.person_key, e.name, `Tell the club that ${e.name} is no longer hosting${why}`)
    : item(eventId, 'remove', e.person_key, e.name, `Remove ${e.name}${why}`)
}

export function openCount(groups: readonly SheetGroup[]): number {
  return groups.reduce((n, g) => n + g.items.length, 0)
}

/** One line per change for the reminder: "Add Cisneros, Felix (Sun, Dec 6, 12:08 PM)". */
export function reminderLines(groups: readonly SheetGroup[], when: (date: string, time: string) => string): string[] {
  return groups.flatMap(g => g.items.map(i => `${i.text} (${when(g.date, g.time)})`))
}

/** The hours, at the venue, a reminder goes out while anything is open. */
export const REMINDER_HOURS: readonly number[] = [8, 12, 16, 20]

export function reminderDue(now: Date, timezone: string): boolean {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', hourCycle: 'h23' }).format(now))
  return REMINDER_HOURS.includes(hour)
}
