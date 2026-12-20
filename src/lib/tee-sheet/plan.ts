// The tee sheet sync: what to change on a synced venue's (Aviara's) own tee
// sheet so it matches the calendar. Pure, so it's tested.
//
// Greg (2026-11-29): every 3 hours, or on Sync, compare the app's sign-ups with
// the club's sheet; add the players who aren't on it, take off those who
// cancelled. Tee times are never created, removed or moved.
//
//   * Slot 1 is the lead host's (Greg's) and is never written, whoever hosts. When
//     somebody else hosts, Greg is told to tell the club. The lead host signed up
//     as a player, with no host, is that slot.
//   * With one foursome that day, the tee time must be right. With several, the
//     tee times only reserve space: Greg pairs everyone up the evening before
//     (and shuffles foursomes on the course). Then only the day matters: anyone
//     at any of its tee times is there, and the missing fill it from the first
//     tee time on. Those changes are only made when Greg clicks for them
//     (`manual`). The lead host is in slot 1 of every booking, so the club's sheet
//     is short of slots then; the players it has no room for are listed for the
//     club. (Greg, 2026-11-30)
//   * A name is taken off only when the app can say why: that person was signed
//     up then (that tee time, or that day) and no longer is. Any other name is left alone and
//     reported.
//   * "Lipper, Greg/Guest" is a placeholder for a friend whose details aren't
//     known yet. It's a taken slot and never changed. The app's unnamed guests
//     should match them one for one; a missing one is added, an extra one
//     reported.
//   * "Lipper, Greg/Player 2" is an empty slot. Clearing a name puts that back,
//     since the club's own clear button leaves ".../Guest", which would read as
//     a placeholder.
//   * A name that only might match (Will / William) is reported, never acted on.
//   * Late requests and the waitlist aren't sign-ups yet: not added, and left
//     alone if already there.

import { effectiveTeeTime } from '@/lib/events/rules'
import { guestSheetName, mightBeSame, readName, sameName, type PersonName } from './names'

// ---- What the two sides say -------------------------------------------------

export interface SheetSlot {
  n: number
  name: string
}

export interface SheetReservation {
  confirmation: string
  /** 'YYYY-MM-DD' */
  date: string
  /** 'HH:MM' */
  time: string
  slots: SheetSlot[]
}

export interface AppEvent {
  id: string
  event_date: string
  tee_time: string
  actual_tee_time: string | null
  foursomes: number
  host_member_id: string | null
  status: 'scheduled' | 'cancelled' | 'completed'
}

export interface AppRegistration {
  event_id: string
  member_id: string
  guests: number
  guest_names: string[]
  /** The last this many guests aren't approved yet: not added, and left alone. */
  guests_requested?: number
  status: 'joined' | 'waitlisted' | 'cancelled'
  awaiting_confirmation: boolean
}

// ---- What to do about it ----------------------------------------------------

export type ChangeKind = 'add' | 'remove' | 'replace' | 'hold'

export interface SheetChange {
  confirmation: string
  slot: number
  from: string
  to: string
  kind: ChangeKind
  date: string
  time: string
  /** A day with several foursomes: never made by the sync on its own. */
  manual?: boolean
}

export interface SheetProblem {
  /** 'tell': nothing's wrong, but the club should be told. */
  kind: 'attention' | 'tell'
  date: string
  time: string
  text: string
}

export interface SyncPlan {
  changes: SheetChange[]
  problems: SheetProblem[]
}

/** "12/8/2026 12:00 PM" as the club writes it. Null when it isn't. */
export function parseSheetTime(text: string): { date: string; time: string } | null {
  const m = /^(\d{1,2})\/(\d{1,2})\/(\d{4}) (\d{1,2}):(\d{2})(?::\d{2})? ([AP])M$/i.exec(text.trim())
  if (!m) return null
  const [, mo = '', d = '', y = '', h = '', mi = '', ap = ''] = m
  const hour = (Number(h) % 12) + (ap.toUpperCase() === 'P' ? 12 : 0)
  if (Number(mo) < 1 || Number(mo) > 12 || Number(d) < 1 || Number(d) > 31 || Number(h) < 1 || Number(h) > 12 || Number(mi) > 59) return null
  return { date: `${y}-${mo.padStart(2, '0')}-${d.padStart(2, '0')}`, time: `${String(hour).padStart(2, '0')}:${mi}` }
}

type SlotState = 'empty' | 'placeholder' | 'named'

/** What a slot other than the first holds; `lead` is slot 1's name. */
export function slotState(name: string, lead: string): SlotState {
  const text = name.trim()
  if (!text || /^player ?\d?$/i.test(text)) return 'empty'
  const same = text.toLowerCase()
  const base = lead.trim().toLowerCase()
  if (base && same.startsWith(`${base}/`)) return /^player ?\d*$/i.test(text.slice(base.length + 1).trim()) ? 'empty' : 'placeholder'
  // The lead host's own name again, or a bare "Guest": held, for someone unknown.
  if (same === base || /^guest\b/i.test(text)) return 'placeholder'
  return 'named'
}

interface Person extends PersonName {
  sheet: string
}

interface Spot {
  r: SheetReservation
  slot: SheetSlot
  /** Slot 1's name, which the club's empty slots and placeholders start with. */
  base: string
  who: PersonName | null
}

const person = (sheet: string | null): Person | null => {
  const read = sheet ? readName(sheet) : null
  return sheet && read ? { ...read, sheet } : null
}

/** The named people of a sign-up (member, then guests), and how many guests have no name yet. */
function peopleOf(r: AppRegistration, nameOf: (id: string) => string | null) {
  const member = person(nameOf(r.member_id))
  const named: Person[] = []
  const pending: Person[] = []
  let unnamed = 0
  const approved = r.guests - (r.guests_requested ?? 0)
  for (let i = 0; i < Math.max(0, r.guests); i++) {
    const g = person(guestSheetName(r.guest_names[i] ?? ''))
    if (g) (i < approved ? named : pending).push(g)
    else if (i < approved) unnamed++
  }
  return { member, guests: named, pending, unnamed }
}

function take<T>(list: T[], match: (x: T) => boolean): T | undefined {
  const i = list.findIndex(match)
  return i < 0 ? undefined : list.splice(i, 1)[0]
}

export function planSync(input: {
  reservations: readonly SheetReservation[]
  events: readonly AppEvent[]
  registrations: readonly AppRegistration[]
  /** A member as the club takes them, "Last, First"; null without both names. */
  nameOf: (memberId: string) => string | null
  leadHostId: string | null
  /** The venue's clock: 'YYYY-MM-DD' and 'HH:MM'. Tee times gone by are left alone. */
  now: { date: string; time: string }
}): SyncPlan {
  const { nameOf, leadHostId, now } = input
  const changes: SheetChange[] = []
  const problems: SheetProblem[] = []

  const regsBy = new Map<string, AppRegistration[]>()
  for (const r of input.registrations) regsBy.set(r.event_id, [...(regsBy.get(r.event_id) ?? []), r])

  const timeOf = (e: AppEvent) => effectiveTeeTime(e).slice(0, 5)

  /** A day's single tee time, or a whole day of several. */
  const planGroup = (date: string, time: string, events: AppEvent[], reservations: SheetReservation[], foursomes: number) => {
    const problem = (text: string, kind: SheetProblem['kind'] = 'attention') => problems.push({ kind, date, time, text })
    const scheduled = events.filter(e => e.status === 'scheduled')
    const several = foursomes > 1
    const manual = several || reservations.length > 1

    // ---- Who the app says is playing, and who it can say no longer is
    const expected: Person[] = []
    const waiting: Person[] = []
    const former: Person[] = []
    let unnamed = 0
    // Signed up for two of the day's events, a person still takes one slot.
    const seen = new Set<string>()
    const expect = (memberId: string, p: Person) => {
      const key = `${memberId} ${p.sheet}`
      if (!seen.has(key)) expected.push(p)
      seen.add(key)
    }
    for (const e of events) {
      const otherHost = !!e.host_member_id && !!leadHostId && e.host_member_id !== leadHostId
      if (e.status === 'scheduled' && otherHost && e.host_member_id) {
        problem(`${nameOf(e.host_member_id) ?? 'Someone else'} is hosting. Let the club know it isn't the name in slot 1.`, 'tell')
      }
      for (const r of regsBy.get(e.id) ?? []) {
        if (r.member_id === e.host_member_id) continue
        const p = peopleOf(r, nameOf)
        const all = [...(p.member ? [p.member] : []), ...p.guests, ...p.pending]
        if (r.status === 'cancelled' || e.status === 'cancelled') { former.push(...all); continue }
        if (r.status === 'waitlisted' || r.awaiting_confirmation) { waiting.push(...all); continue }
        if (r.member_id === leadHostId) {
          // Slot 1 is theirs, unless it's standing in for another host and
          // there's no other slot 1 that day.
          if (otherHost && reservations.length < 2) problem('The name in slot 1 is also signed up as a player here. Check who should be on the tee sheet.')
        } else if (!p.member) {
          problem('A member signed up here has no full name in the app, so was not added.')
        } else {
          expect(r.member_id, p.member)
        }
        for (const g of p.guests) expect(r.member_id, g)
        waiting.push(...p.pending)
        unnamed += p.unnamed
      }
    }

    if (!reservations.length) {
      if (scheduled.length) {
        problem(several
          ? 'The calendar has events this day, but the club’s tee sheet has no reservations.'
          : 'This event is on the calendar, but there is no reservation at this time on the club’s tee sheet.')
      }
      return
    }
    if (several && foursomes > reservations.length) {
      problem(`The calendar has ${foursomes} foursomes this day, but the club’s tee sheet has ${reservations.length} ${reservations.length === 1 ? 'reservation' : 'reservations'}.`)
    }
    const eventTimes = new Set(scheduled.map(timeOf))
    const wrongTime = !several && scheduled.length > 0 && !reservations.some(r => eventTimes.has(r.time))
    if (wrongTime) problem('This event is on the calendar, but there is no reservation at this time on the club’s tee sheet.')

    // ---- The club's slots
    const empties: Spot[] = []
    const named: Spot[] = []
    const there: PersonName[] = []
    let placeholders = 0
    for (const r of reservations) {
      const base = r.slots.find(s => s.n === 1)?.name.trim() ?? ''
      // No booker's name, or no slot 1 at all (the portal shows only Greg's own
      // slot in a reservation somebody else booked with him in it): its empty
      // slots and placeholders can't be told from names. Never written to, but
      // a player already named in it is there, so isn't added somewhere else.
      if (!base) {
        problem(r.slots.some(s => s.n === 1)
          ? `Reservation ${r.confirmation} has no name in slot 1 on the club’s tee sheet, so the sync left it alone. Check it with the club.`
          : `Reservation ${r.confirmation} shows no slot 1 (it may be one somebody else booked with you in it), so the sync left it alone.`)
        for (const slot of r.slots) {
          const who = slotState(slot.name, '') === 'named' ? readName(slot.name) : null
          if (who && take(expected, p => sameName(p, who))) there.push(who)
        }
        continue
      }
      // Put in slot 1 by hand: there already, and not written to.
      const first = readName(base)
      if (first && take(expected, p => sameName(p, first))) there.push(first)
      for (const slot of [...r.slots].sort((a, b) => a.n - b.n)) {
        if (slot.n === 1) continue
        const state = slotState(slot.name, base)
        const spot = { r, slot, base, who: state === 'named' ? readName(slot.name) : null }
        if (state === 'empty') empties.push(spot)
        else if (state === 'placeholder') placeholders++
        else named.push(spot)
      }
    }
    // The calendar's own tee times first; another reservation only where the
    // day has several foursomes to seat.
    const onCalendar = (s: Spot) => eventTimes.has(s.r.time)
    const free = [...empties.filter(onCalendar), ...(several ? empties.filter(s => !onCalendar(s)) : [])]

    // ---- Already there
    for (let i = 0; i < named.length; i++) {
      const who = named[i]?.who
      if (who && take(expected, p => sameName(p, who))) {
        there.push(who)
        named.splice(i--, 1)
      }
    }
    // ---- Might be there: say so, and touch neither
    for (let i = named.length - 1; i >= 0; i--) {
      const spot = named[i]
      const who = spot?.who
      if (!spot || !who) continue
      // Certainly somebody who cancelled: that's an exact match, and wins.
      if (former.some(p => sameName(p, who))) continue
      const maybe = take(expected, p => mightBeSame(p, who))
      if (!maybe) continue
      problem(`“${spot.slot.name}” on the tee sheet may be ${maybe.sheet} in the app. Neither was changed.`)
      named.splice(i, 1)
    }

    // ---- Not signed up
    const freed: Spot[] = []
    for (const spot of named) {
      const who = spot.who
      // Someone who's playing has a second slot: never ours to choose which.
      if (who && there.some(p => sameName(p, who))) problem(`“${spot.slot.name}” is on the tee sheet more than once. Left alone.`)
      else if (who && former.some(p => sameName(p, who))) freed.push(spot)
      else if (who && waiting.some(p => sameName(p, who) || mightBeSame(p, who))) continue
      else problem(`“${spot.slot.name}” is on the tee sheet but not signed up in the app. Left alone.`)
    }

    const change = (spot: Spot, to: string, kind: ChangeKind) =>
      changes.push({ confirmation: spot.r.confirmation, slot: spot.slot.n, from: spot.slot.name, to, kind, date, time: spot.r.time, ...(manual ? { manual } : {}) })

    // ---- Add the missing
    const noRoom: string[] = []
    for (const p of wrongTime ? [] : expected) {
      const spot = free.shift()
      const reuse = spot ? undefined : freed.shift()
      if (spot) change(spot, p.sheet, 'add')
      else if (reuse) change(reuse, p.sheet, 'replace')
      else noRoom.push(p.sheet)
    }
    // ---- Take off the rest of those who cancelled
    for (const spot of freed) change(spot, `${spot.base}/Player ${spot.slot.n}`, 'remove')

    // ---- Guests not named yet, one placeholder each
    for (let i = placeholders; i < unnamed && !wrongTime; i++) {
      const spot = free.shift()
      if (spot) change(spot, `${spot.base}/Guest`, 'hold')
      else noRoom.push('a guest without a name yet')
    }
    if (noRoom.length && several) {
      problem(`No room on the club’s tee sheet for ${noRoom.join('; ')}. Include them on the list you send.`, 'tell')
    } else {
      for (const who of noRoom) problem(`${who.startsWith('a guest') ? 'A guest without a name yet' : who} is signed up but there is no free slot on the tee sheet.`)
    }
    if (placeholders > unnamed) {
      problem(`The tee sheet holds ${placeholders} guest ${placeholders === 1 ? 'slot' : 'slots'} but the app has ${unnamed || 'no'} unnamed ${unnamed === 1 ? 'guest' : 'guests'} here. Left alone.`)
    }
  }

  const dates = [...new Set([...input.reservations.map(r => r.date), ...input.events.map(e => e.event_date)])]
  for (const date of dates.filter(d => d >= now.date).sort()) {
    const reservations = input.reservations
      .filter(r => r.date === date)
      .sort((a, b) => a.time.localeCompare(b.time) || a.confirmation.localeCompare(b.confirmation))
    const events = input.events.filter(e => e.event_date === date && e.status !== 'completed')
    const times = [...new Set([...reservations.map(r => r.time), ...events.map(timeOf)])].sort()
    const foursomes = events.reduce((n, e) => n + (e.status === 'scheduled' ? Math.max(1, e.foursomes) : 0), 0)
    const gone = (time: string) => date === now.date && time <= now.time

    if (foursomes > 1 || reservations.length > 1) {
      // Under way, the groups already out may be gone from the sheet, and their
      // players would be read as missing.
      if (times[0] && !gone(times[0])) planGroup(date, times[0], events, reservations, foursomes)
      continue
    }
    for (const time of times) {
      if (!gone(time)) planGroup(date, time, events.filter(e => timeOf(e) === time), reservations.filter(r => r.time === time), foursomes)
    }
  }

  const order = (p: SheetProblem) => `${p.date} ${p.time}`
  problems.sort((a, b) => order(a).localeCompare(order(b)))
  return { changes, problems }
}

// ---- In words ---------------------------------------------------------------

export function changeText(c: Pick<SheetChange, 'kind' | 'from' | 'to'>): string {
  switch (c.kind) {
    case 'add': return `Add ${c.to}`
    case 'remove': return `Remove ${c.from}`
    case 'replace': return `Replace ${c.from} with ${c.to}`
    case 'hold': return 'Hold a slot for a guest'
  }
}

// ---- Reading what the extension sends ---------------------------------------

/** The club's reservations as the extension posts them. Null when any isn't understood: a partial sheet is never planned from. */
export function parseReservations(value: unknown): SheetReservation[] | null {
  if (!Array.isArray(value) || value.length > 400) return null
  const out: SheetReservation[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    if (!raw || typeof raw !== 'object') return null
    const { confirmation, tee_time, slots } = raw as Record<string, unknown>
    const when = typeof tee_time === 'string' ? parseSheetTime(tee_time) : null
    if (typeof confirmation !== 'string' || !/^\d{1,15}$/.test(confirmation) || seen.has(confirmation) || !when) return null
    if (!Array.isArray(slots) || !slots.length || slots.length > 8) return null
    seen.add(confirmation)
    const parsed: SheetSlot[] = []
    for (const s of slots) {
      const { n, name } = (s ?? {}) as Record<string, unknown>
      if (!Number.isInteger(n) || typeof name !== 'string' || name.length > 120) return null
      parsed.push({ n: n as number, name })
    }
    // A reservation with no slot 1 is read (the plan leaves it alone); one
    // with a slot number twice is not.
    if (new Set(parsed.map(s => s.n)).size !== parsed.length) return null
    out.push({ confirmation, ...when, slots: parsed })
  }
  return out
}

// ---- Is the sync running ----------------------------------------------------

/** The extension syncs every 3 hours; an hour's grace. */
export const SYNC_OVERDUE_HOURS = 4
/** Overnight the computer may be asleep; the first check of the day allows for it. */
export const SYNC_OVERDUE_MORNING_HOURS = 14
/** Venue hours at which the app checks on the sync and reminds. */
export const CHECK_HOURS: readonly number[] = [8, 12, 16, 20]

export function venueHour(now: Date, timezone: string): number {
  return Number(new Intl.DateTimeFormat('en-US', { timeZone: timezone, hour: 'numeric', hourCycle: 'h23' }).format(now))
}

/** 'YYYY-MM-DD' and 'HH:MM' on the venue's clock. */
export function venueNow(now: Date, timezone: string): { date: string; time: string } {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  }).formatToParts(now)
  const get = (t: string) => parts.find(p => p.type === t)?.value ?? ''
  return { date: `${get('year')}-${get('month')}-${get('day')}`, time: `${get('hour')}:${get('minute')}` }
}

export function syncOverdue(lastDone: Date | null, now: Date, hour: number): boolean {
  if (!lastDone) return true
  const allowed = hour < 12 ? SYNC_OVERDUE_MORNING_HOURS : SYNC_OVERDUE_HOURS
  return now.getTime() - lastDone.getTime() > allowed * 3_600_000
}
