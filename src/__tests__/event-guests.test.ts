import { beforeEach, describe, expect, it } from 'vitest'
import {
  approvedGuests, guestPolicy, guestRule, guestsToApprove, guestsWithoutAsking, mostGuests, requestedGuests, type GuestVenue,
} from '@/lib/events/guests'
import { answerGuestRequest, joinEvent } from '@/lib/events/join'
import { contactGroups } from '@/lib/events/contact-list'

const aviara: GuestVenue = { community: 'san-diego', synced: true, allowsGuests: false }
const hosted: GuestVenue = { community: 'san-diego', synced: false, allowsGuests: true }
const orange: GuestVenue = { community: 'orange-county', synced: false, allowsGuests: false }
const one = { foursomes: 1 }
const two = { foursomes: 2 }
const reg = (member_id: string, guests: number, guests_requested = 0, status: 'joined' | 'waitlisted' | 'cancelled' = 'joined') =>
  ({ member_id, guests, guests_requested, status })

describe('guestPolicy (Greg, 2026-12-20)', () => {
  it('welcomes guests at every Aviara event, whatever the venue switch says', () => {
    expect(guestPolicy(one, aviara)).toEqual({ perMember: 1, perEvent: null })
    expect(guestPolicy(two, aviara)).toEqual({ perMember: 1, perEvent: null })
  })
  it('takes none at a San Diego hosted single foursome; several foursomes follow the venue’s switch', () => {
    expect(mostGuests(guestPolicy(one, hosted))).toBe(0)
    expect(guestPolicy(two, hosted).perMember).toBe(1)
    expect(mostGuests(guestPolicy(two, { ...hosted, allowsGuests: false }))).toBe(0)
  })
  it('elsewhere: one for a single foursome in total, one per member for several', () => {
    expect(guestPolicy(one, orange)).toEqual({ perMember: 1, perEvent: 1 })
    expect(guestPolicy(two, orange)).toEqual({ perMember: 1, perEvent: null })
  })
  it('reads as a short rule for the concierge', () => {
    expect(guestRule(guestPolicy(one, aviara))).toBe('welcome, one non-member guest per member per calendar month; more by request')
    expect(guestRule(guestPolicy(one, hosted))).toBe('none')
    expect(guestRule(guestPolicy(one, orange))).toContain('one for the whole event')
  })
})

describe('asking for more', () => {
  it('a single foursome’s second guest needs approval, whoever brings them', () => {
    const p = guestPolicy(one, orange)
    expect(guestsToApprove(p, [], 'sam', 1, 0)).toBe(0)
    expect(guestsToApprove(p, [], 'sam', 2, 0)).toBe(1)
    expect(guestsToApprove(p, [reg('dana', 1)], 'sam', 1, 0)).toBe(1)
  })
  it('a guest still waiting, or on the waitlist, or cancelled, doesn’t use the place', () => {
    const p = guestPolicy(one, orange)
    expect(guestsWithoutAsking(p, [reg('a', 1, 1), reg('b', 1, 0, 'waitlisted'), reg('c', 1, 0, 'cancelled')], 'sam', 0)).toBe(1)
  })
  it('one guest a month each, wherever the round is', () => {
    for (const p of [guestPolicy(one, aviara), guestPolicy(two, hosted), guestPolicy(two, orange)]) {
      expect(guestsToApprove(p, [], 'sam', 1, 0)).toBe(0)
      expect(guestsToApprove(p, [], 'sam', 2, 0)).toBe(1)
      expect(guestsToApprove(p, [], 'sam', 1, 1)).toBe(1)
      expect(guestsToApprove(p, [], 'sam', 1, 2)).toBe(1)
    }
  })
  it('splits the names: the last ones are waiting', () => {
    const r = { guest_names: ['Al', 'Bo', 'Cy'], guests_requested: 1 }
    expect(approvedGuests(r)).toEqual(['Al', 'Bo'])
    expect(requestedGuests(r)).toEqual(['Cy'])
    expect(approvedGuests({ guest_names: ['Al'] })).toEqual(['Al'])
  })
  it('leaves an unapproved guest off the contact list', () => {
    const groups = contactGroups(
      [{ id: 'e', course_id: 'c', event_date: '2027-01-15', host_member_id: 'h' }],
      [{ event_id: 'e', member_id: 'm', status: 'joined', guest_names: ['Al', 'Bo'], guests_requested: 1 }],
    )
    expect(groups[0]?.guestNames).toEqual(['Al'])
  })
})

// ---- Through the server side, against a small stand-in for the database ------

type Row = Record<string, unknown>
const db = { event: {} as Row, course: {} as Row, regs: [] as Row[] }
const admin = {
  rpc: async (_fn: string, p: { p_member_id: string; p_guests: number; p_guest_names: string[] }) => {
    const row = { id: `r-${p.p_member_id}`, event_id: 'e', member_id: p.p_member_id, guests: p.p_guests, guest_names: p.p_guest_names, event: db.event, guests_requested: 0, status: 'joined', awaiting_confirmation: false }
    db.regs.push(row)
    return { data: { ...row }, error: null }
  },
  from: (table: string) => {
    const where: [string, unknown][] = []
    let change: Row | null = null
    const rows = () => (table === 'events' ? [db.event] : table === 'courses' ? [db.course] : db.regs).filter(r => table === 'courses' || where.every(([k, v]) => (k === 'event_id' ? (r.event_id ?? 'e') === v : r[k] === v)))
    const run = () => { const hit = rows(); if (change) hit.forEach(r => Object.assign(r, change)); return hit }
    const chain = {
      select: () => chain,
      eq: (k: string, v: unknown) => { where.push([k, v]); return chain },
      gt: () => chain,
      update: (v: Row) => { change = v; return chain },
      maybeSingle: async () => ({ data: run().map(r => ({ ...r }))[0] ?? null, error: null }),
      then: (f: (r: unknown) => unknown) => Promise.resolve({ data: run().map(r => ({ ...r })), error: null }).then(f),
    }
    return chain
  },
} as never

const now = new Date('2027-01-01T18:00:00Z')
const join = (memberId: string, guestNames: string[]) => joinEvent(admin, { eventId: 'e', memberId, guestNames, now })

beforeEach(() => {
  db.event = { id: 'e', course_id: 'c', event_date: '2027-01-15', tee_time: '12:00:00', actual_tee_time: null, foursomes: 1, host_member_id: 'host', confirmed_with_course: true, status: 'scheduled' }
  db.course = { timezone: 'America/Los_Angeles', booking_window_days: 60, community: { slug: 'orange-county' } }
  db.regs = []
})

describe('joining with guests', () => {
  it('the first guest is in and the next member’s is held for approval', async () => {
    expect(await join('sam', ['Al'])).toMatchObject({ ok: true, value: { guests_requested: 0 } })
    expect(await join('dana', ['Bo'])).toMatchObject({ ok: true, value: { guests_requested: 1, awaiting_confirmation: false } })
    expect(db.regs[1]).toMatchObject({ guests: 1, guests_requested: 1 })
  })
  it('refuses any guest at a San Diego hosted single foursome, and takes them at Aviara', async () => {
    db.course = { ...db.course, community: { slug: 'san-diego' }, allow_non_member_guests: true }
    expect(await join('sam', ['Al'])).toEqual({ ok: false, error: 'guests_not_allowed' })
    expect(db.regs).toEqual([])
    db.course.tee_sheet_synced = true
    expect(await join('sam', ['Al'])).toMatchObject({ ok: true, value: { guests_requested: 0 } })
  })
})

describe('one guest a month', () => {
  const earlier = (date: string, over: Row = {}) => ({ event_id: 'old', member_id: 'sam', status: 'joined', guests: 1, guests_requested: 0, event: { event_date: date, status: 'scheduled' }, ...over })
  beforeEach(() => { db.course = { ...db.course, community: { slug: 'san-diego' }, tee_sheet_synced: true } })
  it('a second guest the same month waits, even at another round', async () => {
    db.regs.push(earlier('2027-01-04'))
    expect(await join('sam', ['Al'])).toMatchObject({ ok: true, value: { guests_requested: 1 } })
  })
  it('another month, a cancelled round or a guest never approved doesn’t count', async () => {
    db.regs.push(earlier('2026-12-30'), earlier('2027-01-05', { event: { event_date: '2027-01-05', status: 'cancelled' } }), earlier('2027-01-06', { guests_requested: 1 }))
    expect(await join('sam', ['Al'])).toMatchObject({ ok: true, value: { guests_requested: 0 } })
  })
})

describe('answering a guest request', () => {
  beforeEach(async () => { await join('sam', ['Al', 'Bo']) })
  it('approve keeps everyone', async () => {
    expect(await answerGuestRequest(admin, { eventId: 'e', memberId: 'sam', decision: 'confirm' })).toEqual({ ok: true, value: { id: 'r-sam', guests: ['Bo'] } })
    expect(db.regs[0]).toMatchObject({ guests: 2, guests_requested: 0, guest_names: ['Al', 'Bo'] })
  })
  it('decline takes off only the guest asked about, once', async () => {
    await answerGuestRequest(admin, { eventId: 'e', memberId: 'sam', decision: 'decline' })
    expect(db.regs[0]).toMatchObject({ guests: 1, guests_requested: 0, guest_names: ['Al'], status: 'joined' })
    expect(await answerGuestRequest(admin, { eventId: 'e', memberId: 'sam', decision: 'decline' })).toEqual({ ok: false, error: 'no_guest_request' })
  })
})
