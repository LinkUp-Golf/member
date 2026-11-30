import { describe, it, expect } from 'vitest'
import { guestSheetName, memberSheetName, mightBeSame, readName, sameName, type PersonName } from '@/lib/tee-sheet/names'
import {
  parseReservations,
  parseSheetTime,
  planSync,
  slotState,
  syncOverdue,
  venueHour,
  venueNow,
  type AppEvent,
  type AppRegistration,
  type SheetReservation,
} from '@/lib/tee-sheet/plan'

const GREG = 'Lipper, Greg'
const P = (n: number) => `${GREG}/Player ${n}`
const GUEST = `${GREG}/Guest`
const NAMES: Record<string, string | null> = {
  greg: GREG, felix: 'Cisneros, Felix', andrew: 'Paige, Andrew', will: 'Ater, Will', laura: 'Lee, Laura', jim: "O'Grady, Jim", nameless: null,
}

const sheet = (s2 = P(2), s3 = P(3), s4 = P(4), over: Partial<SheetReservation> = {}): SheetReservation => ({
  confirmation: '100', date: '2026-12-06', time: '12:08',
  slots: [{ n: 1, name: GREG }, { n: 2, name: s2 }, { n: 3, name: s3 }, { n: 4, name: s4 }], ...over,
})
const event = (over: Partial<AppEvent> = {}): AppEvent => ({
  id: 'e1', event_date: '2026-12-06', tee_time: '12:08:00', actual_tee_time: null, host_member_id: 'greg', status: 'scheduled', ...over,
})
const reg = (member_id: string, over: Partial<AppRegistration> = {}): AppRegistration => ({
  event_id: 'e1', member_id, guests: 0, guest_names: [], status: 'joined', awaiting_confirmation: false, ...over,
})
const plan = (reservations: SheetReservation[], events: AppEvent[], registrations: AppRegistration[], now = { date: '2026-11-29', time: '10:00' }) =>
  planSync({ reservations, events, registrations, nameOf: id => NAMES[id] ?? null, captainId: 'greg', now })
const moves = (p: ReturnType<typeof plan>) => p.changes.map(c => [c.slot, c.from, c.to])

describe('adding', () => {
  it('puts a missing player in the first empty slot, and never in slot 1', () => {
    const p = plan([sheet()], [event()], [reg('felix')])
    expect(moves(p)).toEqual([[2, P(2), 'Cisneros, Felix']])
    expect(p.problems).toEqual([])
  })

  it('does nothing when they are already there, however the name was typed', () => {
    for (const typed of ['Cisneros, Felix', 'Felix Cisneros', 'CISNEROS,FELIX', 'cisneros, felix J.']) {
      expect(plan([sheet(typed)], [event()], [reg('felix')])).toEqual({ changes: [], problems: [] })
    }
  })

  it('settles: planning from its own result changes nothing', () => {
    const regs = [reg('felix', { guests: 1, guest_names: ['Guest'] }), reg('andrew')]
    const first = plan([sheet()], [event()], regs)
    const after = sheet()
    first.changes.forEach(c => { const s = after.slots.find(x => x.n === c.slot); if (s) s.name = c.to })
    expect(first.changes).toHaveLength(3)
    expect(plan([after], [event()], regs)).toEqual({ changes: [], problems: [] })
  })

  it('reports a player there is no room for', () => {
    const p = plan([sheet('A, A', 'B, B', 'C, C')], [event()], [reg('felix')])
    expect(p.changes).toEqual([])
    expect(p.problems.some(x => x.text.includes('no free slot'))).toBe(true)
  })

  it('never types an email or half a name', () => {
    const p = plan([sheet()], [event()], [reg('nameless')])
    expect(p.changes).toEqual([])
    expect(p.problems[0]?.text).toContain('no full name')
  })

  it('leaves late requests and the waitlist off, and alone if already there', () => {
    for (const r of [reg('felix', { awaiting_confirmation: true }), reg('felix', { status: 'waitlisted' })]) {
      expect(plan([sheet()], [event()], [r])).toEqual({ changes: [], problems: [] })
      expect(plan([sheet('Cisneros, Felix')], [event()], [r])).toEqual({ changes: [], problems: [] })
    }
  })

  it('goes by the actual tee time', () => {
    const p = plan([sheet(P(2), P(3), P(4), { time: '12:17' })], [event({ actual_tee_time: '12:17:00' })], [reg('felix')])
    expect(moves(p)).toEqual([[2, P(2), 'Cisneros, Felix']])
  })
})

describe('taking off', () => {
  it('clears a cancelled player to an empty slot, not to a guest placeholder', () => {
    const p = plan([sheet('Cisneros, Felix')], [event()], [reg('felix', { status: 'cancelled' })])
    expect(moves(p)).toEqual([[2, 'Cisneros, Felix', P(2)]])
    expect(slotState(P(2), GREG)).toBe('empty')
  })

  it('keeps one who cancelled and joined again', () => {
    const p = plan([sheet('Cisneros, Felix')], [event()], [reg('felix', { status: 'cancelled' }), reg('felix')])
    expect(p).toEqual({ changes: [], problems: [] })
  })

  it('takes their named guest off with them', () => {
    const p = plan([sheet('Cisneros, Felix', 'Lee, Sam')], [event()], [reg('felix', { status: 'cancelled', guests: 1, guest_names: ['Sam Lee'] })])
    expect(p.changes.map(c => c.slot)).toEqual([2, 3])
  })

  it('never removes a name the app cannot explain', () => {
    const p = plan([sheet('Stranger, Sam')], [event()], [])
    expect(p.changes).toEqual([])
    expect(p.problems[0]?.text).toContain('Left alone')
  })

  it('never removes a name from another tee time or another day', () => {
    const other = event({ id: 'e2', tee_time: '12:17:00' })
    const p = plan([sheet('Cisneros, Felix')], [event(), other], [reg('felix', { event_id: 'e2', status: 'cancelled' })])
    expect(p.changes).toEqual([])
  })

  it('clears the players of a cancelled event, and adds nobody', () => {
    const p = plan([sheet('Cisneros, Felix')], [event({ status: 'cancelled' })], [reg('felix'), reg('andrew')])
    expect(moves(p)).toEqual([[2, 'Cisneros, Felix', P(2)]])
  })

  it('swaps in one step when the foursome is full', () => {
    const p = plan([sheet('Cisneros, Felix', 'Lee, Laura', 'Ater, Will')], [event()],
      [reg('felix', { status: 'cancelled' }), reg('laura'), reg('will'), reg('andrew')])
    expect(moves(p)).toEqual([[2, 'Cisneros, Felix', 'Paige, Andrew']])
  })
})

describe('names that only might match', () => {
  it('reports Will / William and touches neither', () => {
    const p = plan([sheet('Ater, William')], [event()], [reg('will')])
    expect(p.changes).toEqual([])
    expect(p.problems[0]?.text).toContain('may be')
  })

  it('does not remove a near match of somebody who cancelled', () => {
    const p = plan([sheet('Ater, William')], [event()], [reg('will', { status: 'cancelled' })])
    expect(p.changes).toEqual([])
  })

  const near = (a: string, b: string) => mightBeSame(readName(a) as PersonName, readName(b) as PersonName)
  it('tells family apart, and spots typos', () => {
    expect(near('Lee, Dwayne', 'Lee, Laura')).toBe(false)
    expect(near('Niznik, Brian', 'Jackie Niznik')).toBe(false)
    expect(near('Paige, Andrew', 'Page, Andrew')).toBe(true)
    expect(near('Smith, Bob', 'Robert Smith')).toBe(true)
    expect(near('Felix, Cisneros', 'Cisneros, Felix')).toBe(true)
  })
})

describe('guest placeholders', () => {
  it('leaves them alone when they match the app one for one', () => {
    const p = plan([sheet('Cisneros, Felix', GUEST)], [event()], [reg('felix', { guests: 1, guest_names: ['TBD'] })])
    expect(p).toEqual({ changes: [], problems: [] })
  })

  it('never writes over one, even to fit a player in', () => {
    const p = plan([sheet(GUEST, GUEST, GUEST)], [event()], [reg('felix')])
    expect(p.changes).toEqual([])
    expect(p.problems.map(x => x.text).join()).toMatch(/no free slot.*holds 3 guest slots/)
  })

  it('reports one the app has no guest for, and holds a slot the sheet is missing', () => {
    expect(plan([sheet(GUEST)], [event()], []).problems[0]?.text).toContain('holds 1 guest slot')
    const p = plan([sheet('Cisneros, Felix')], [event()], [reg('felix', { guests: 1 })])
    expect(moves(p)).toEqual([[3, P(3), GUEST]])
  })

  it('counts a guest known by first name only as not named yet', () => {
    expect(guestSheetName('Sam')).toBeNull()
    expect(guestSheetName("guest of Greg's")).toBeNull()
    expect(guestSheetName('mary jane watson')).toBe('Watson, Mary Jane')
  })
})

describe('several foursomes on one day', () => {
  const early = (a?: string, b?: string, c?: string) => sheet(a, b, c, { confirmation: '99', time: '12:00' })
  const first = event({ id: 'e0', tee_time: '12:00:00' })

  it('does not add someone already at another of the day’s tee times', () => {
    const p = plan([early(), sheet('Lee, Laura')], [first, event()], [reg('laura', { event_id: 'e0' })])
    expect(p.changes).toEqual([])
    expect(p.problems).toEqual([{ kind: 'tell', date: '2026-12-06', time: '12:00', text: 'Lee, Laura is signed up for this tee time but is at 12:08 PM on the tee sheet. Left alone.' }])
  })

  it('nor someone who may be, however their middle name was entered', () => {
    const nameOf = () => 'Francis Gaetani, Christopher'
    const p = planSync({
      reservations: [early('Gaetani, Chris'), sheet()], events: [first, event()], registrations: [reg('chris')],
      nameOf, captainId: 'greg', now: { date: '2026-11-29', time: '10:00' },
    })
    expect(p.changes).toEqual([])
    expect(p.problems.map(x => x.text)).toEqual(['“Gaetani, Chris” at 12:00 PM on the tee sheet may be Francis Gaetani, Christopher, signed up for this tee time. Neither was changed.'])
  })

  it('adds one who is on both days’ lists but on the sheet only another day', () => {
    const p = plan([sheet('Lee, Laura', P(3), P(4), { confirmation: '98', date: '2026-12-05' }), sheet()], [event()], [reg('laura')])
    expect(p.changes.map(c => c.to)).toEqual(['Lee, Laura'])
  })

  it('moves a player who cancelled one tee time and joined the other', () => {
    const p = plan([early('Lee, Laura'), sheet()], [first, event()], [reg('laura', { event_id: 'e0', status: 'cancelled' }), reg('laura')])
    expect(p.changes.map(c => [c.confirmation, c.slot, c.to])).toEqual([['99', 2, P(2)], ['100', 2, 'Lee, Laura']])
  })
})

describe('what needs Greg', () => {
  it('reads the Captain signed up with no host as slot 1', () => {
    expect(plan([sheet()], [event({ host_member_id: null })], [reg('greg')])).toEqual({ changes: [], problems: [] })
    expect(plan([sheet()], [event({ host_member_id: 'jim' })], [reg('greg')]).problems).toHaveLength(2)
  })

  it('says when somebody else hosts, without changing slot 1', () => {
    const p = plan([sheet()], [event({ host_member_id: 'jim' })], [])
    expect(p.changes).toEqual([])
    expect(p.problems).toMatchObject([{ kind: 'tell' }])
  })

  it('says when an event has no reservation, and never books one', () => {
    const p = plan([], [event()], [reg('felix')])
    expect(p.changes).toEqual([])
    expect(p.problems[0]?.text).toContain('no reservation')
  })

  it('says nothing about an empty reservation that is not on the calendar', () => {
    expect(plan([sheet()], [], [])).toEqual({ changes: [], problems: [] })
  })

  it('leaves tee times gone by alone', () => {
    const now = { date: '2026-12-06', time: '12:08' }
    expect(plan([sheet('Stranger, Sam')], [event()], [reg('felix')], now)).toEqual({ changes: [], problems: [] })
  })
})

describe('reading the club’s sheet', () => {
  it('reads its times', () => {
    expect(parseSheetTime('12/8/2026 12:00 PM')).toEqual({ date: '2026-12-08', time: '12:00' })
    expect(parseSheetTime('1/27/2027 1:30 PM')).toEqual({ date: '2027-01-27', time: '13:30' })
    expect(parseSheetTime('1/27/2027 12:05 AM')?.time).toBe('00:05')
    expect(parseSheetTime('tomorrow')).toBeNull()
  })

  it('refuses a sheet any part of which it cannot read', () => {
    const good = { confirmation: '1', tee_time: '12/8/2026 12:00 PM', slots: [{ n: 1, name: GREG }] }
    expect(parseReservations([good])).toHaveLength(1)
    for (const bad of [
      [good, { ...good, confirmation: '2', tee_time: '' }],
      [good, good],
      [{ ...good, slots: [] }],
      [{ ...good, slots: [{ n: 2, name: 'x' }] }],
      'nope',
    ]) expect(parseReservations(bad)).toBeNull()
  })

  it('tells an empty slot, a placeholder and a name apart', () => {
    expect(['', P(2), 'Player 3'].map(n => slotState(n, GREG))).toEqual(['empty', 'empty', 'empty'])
    expect([GUEST, GREG, 'Guest'].map(n => slotState(n, GREG))).toEqual(['placeholder', 'placeholder', 'placeholder'])
    expect(slotState('Cisneros, Felix', GREG)).toBe('named')
  })
})

describe('names', () => {
  it('writes members last name first, only with both', () => {
    expect(memberSheetName('felix', 'cisneros')).toBe('Cisneros, Felix')
    expect(memberSheetName('Felix', '')).toBeNull()
    expect(memberSheetName('<b>', 'x')).toBeNull()
  })
  it('ignores accents and Jr.', () => {
    expect(sameName(readName('Peña, José') as PersonName, readName('jose pena Jr.') as PersonName)).toBe(true)
  })
})

describe('whether the sync is running', () => {
  const at = (s: string) => new Date(s)
  it('allows for a night asleep, but not an afternoon', () => {
    expect(syncOverdue(null, at('2026-12-06T16:00:00Z'), 8)).toBe(true)
    expect(syncOverdue(at('2026-12-06T04:00:00Z'), at('2026-12-06T16:00:00Z'), 8)).toBe(false)
    expect(syncOverdue(at('2026-12-06T18:00:00Z'), at('2026-12-07T00:00:00Z'), 16)).toBe(true)
  })
  it('goes by the venue clock, across the clock change', () => {
    expect(venueHour(at('2026-12-06T16:00:00Z'), 'America/Los_Angeles')).toBe(8)
    expect(venueHour(at('2026-07-06T15:00:00Z'), 'America/Los_Angeles')).toBe(8)
    expect(venueNow(at('2026-12-07T05:30:00Z'), 'America/Los_Angeles')).toEqual({ date: '2026-12-06', time: '21:30' })
  })
})
