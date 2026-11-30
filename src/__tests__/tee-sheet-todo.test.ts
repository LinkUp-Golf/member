import { describe, it, expect } from 'vitest'
import {
  guestSheetName,
  openCount,
  reminderDue,
  reminderLines,
  sheetName,
  teeSheetGroups,
  type SheetEntry,
  type SheetEvent,
  type SheetRegistration,
} from '@/lib/tee-sheet/todo'

const event = (over: Partial<SheetEvent> = {}): SheetEvent => ({
  id: 'e1', event_date: '2026-12-06', tee_time: '12:08:00', actual_tee_time: null,
  foursomes: 1, host_member_id: 'greg', status: 'scheduled', ...over,
})
const reg = (over: Partial<SheetRegistration> = {}): SheetRegistration => ({
  event_id: 'e1', member_id: 'felix', guests: 0, guest_names: [], ...over,
})
const entry = (over: Partial<SheetEntry> = {}): SheetEntry => ({
  event_id: 'e1', person_key: 'm:felix', name: 'Cisneros, Felix', event_date: '2026-12-06', tee_time: '12:08:00', ...over,
})
const NAMES: Record<string, string> = { felix: 'Cisneros, Felix', andrew: 'Paige, Andrew', jim: "O'Grady, Jim" }
const list = (events: SheetEvent[], registrations: SheetRegistration[], entries: SheetEntry[] = [], today = '2026-11-29') =>
  teeSheetGroups({ events, registrations, entries, nameOf: id => NAMES[id] ?? id, captainId: 'greg', today })
const texts = (...args: Parameters<typeof list>) => list(...args).flatMap(g => g.items.map(i => i.text))

describe('the tee sheet list', () => {
  it('lists a sign-up until it is entered, and never the Captain in slot 1', () => {
    expect(texts([event()], [reg()])).toEqual(['Add Cisneros, Felix'])
    expect(texts([event()], [reg()], [entry()])).toEqual([])
  })

  it('lists a player entered and then cancelled, and drops one who cancelled before being entered', () => {
    expect(texts([event()], [], [entry()])).toEqual(['Remove Cisneros, Felix'])
    expect(texts([event()], [])).toEqual([])
  })

  it('shows a swap as one off and one on', () => {
    expect(texts([event()], [reg({ member_id: 'andrew' })], [entry()])).toEqual(['Remove Cisneros, Felix', 'Add Paige, Andrew'])
  })

  it('lists guests apart from their member, two of the same name included', () => {
    const groups = list([event({ foursomes: 2 })], [reg({ guests: 3, guest_names: ['Sam Lee', 'sam lee'] })])
    expect(groups[0]?.items.map(i => i.name)).toEqual(['Cisneros, Felix', 'Lee, Sam', 'Lee, Sam', 'Guest of Cisneros, Felix'])
    expect(new Set(groups[0]?.items.map(i => i.id)).size).toBe(4)
  })

  it('asks for the club to be told when somebody other than the Captain hosts, and when that changes back', () => {
    expect(texts([event({ host_member_id: 'jim' })], [])).toEqual(["Tell the club that O'Grady, Jim is hosting"])
    expect(texts([event()], [], [entry({ person_key: 'host:jim', name: "O'Grady, Jim" })]))
      .toEqual(["Tell the club that O'Grady, Jim is no longer hosting"])
  })

  it('lists no host note for an event with no host', () => {
    expect(texts([event({ host_member_id: null })], [])).toEqual([])
  })

  it('asks for one move when the date or tee time changes, going by the actual tee time', () => {
    const two = [reg(), reg({ member_id: 'andrew' })]
    const entered = [entry(), entry({ person_key: 'm:andrew', name: 'Paige, Andrew' })]
    const moved = list([event({ actual_tee_time: '12:25:00' })], two, entered)
    expect(moved[0]?.items.map(i => i.action)).toEqual(['move'])
    expect(moved[0]?.items[0]?.text).toContain('to 2026-12-06 12:25')
    // A second move is a different change: ticking the first can't settle it.
    const again = list([event({ actual_tee_time: '12:34:00' })], two, entered)
    expect(again[0]?.items[0]?.id).not.toBe(moved[0]?.items[0]?.id)
  })

  it('takes everyone off a cancelled event, and one deleted or moved to another venue', () => {
    expect(texts([event({ status: 'cancelled' })], [reg()], [entry()])[0]).toContain('Remove Cisneros, Felix')
    expect(texts([], [], [entry()])[0]).toContain('Remove Cisneros, Felix')
  })

  it('leaves past days and completed events alone', () => {
    expect(texts([event()], [reg()], [], '2026-12-07')).toEqual([])
    expect(texts([], [], [entry()], '2026-12-07')).toEqual([])
    expect(texts([event({ status: 'completed' })], [], [entry()])).toEqual([])
  })

  it('still lists today', () => {
    expect(texts([event()], [reg()], [], '2026-12-06')).toEqual(['Add Cisneros, Felix'])
  })

  it('runs by date, then tee time', () => {
    const groups = list(
      [event({ id: 'b', event_date: '2026-12-07' }), event({ id: 'a2' }), event({ id: 'a1', tee_time: '12:00:00' })],
      ['b', 'a2', 'a1'].map(event_id => reg({ event_id })),
    )
    expect(groups.map(g => g.event_id)).toEqual(['a1', 'a2', 'b'])
    expect(openCount(groups)).toBe(3)
    expect(reminderLines(groups, (d, t) => `${d} ${t}`)[0]).toBe('Add Cisneros, Felix (2026-12-06 12:00)')
  })
})

describe('names as the club takes them', () => {
  it('puts the last name first', () => {
    expect(sheetName('felix', 'cisneros')).toBe('Cisneros, Felix')
    expect(sheetName('Felix', '')).toBe('Felix')
    expect(sheetName(null, null, 'a@b.co')).toBe('a@b.co')
    expect(guestSheetName('mary jane watson')).toBe('Watson, Mary Jane')
    expect(guestSheetName('Watson, Mary')).toBe('Watson, Mary')
    expect(guestSheetName('Cher')).toBe('Cher')
  })
})

describe('reminderDue', () => {
  it('goes by the venue clock, across the clock change', () => {
    expect(reminderDue(new Date('2026-12-06T16:00:00Z'), 'America/Los_Angeles')).toBe(true)  // 8 AM PST
    expect(reminderDue(new Date('2026-07-06T15:00:00Z'), 'America/Los_Angeles')).toBe(true)  // 8 AM PDT
    expect(reminderDue(new Date('2026-12-06T17:00:00Z'), 'America/Los_Angeles')).toBe(false)
  })
})
