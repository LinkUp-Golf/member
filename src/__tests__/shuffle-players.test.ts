import { describe, expect, it } from 'vitest'
import {
  shuffleCsv,
  shufflePlayers,
  shuffleTsv,
  type ShuffleEvent,
  type ShuffleMember,
  type ShuffleRegistration,
} from '@/lib/events/shuffle-players'

const ev = (id: string, tee: string, host: string | null = null, course = 'c1', actual: string | null = null): ShuffleEvent =>
  ({ id, course_id: course, tee_time: tee, actual_tee_time: actual, host_member_id: host })
const reg = (event_id: string, member_id: string, joined_at: string, over: Partial<ShuffleRegistration> = {}): ShuffleRegistration =>
  ({ event_id, member_id, status: 'joined', joined_at, ...over })
const mem = (id: string, first: string, last: string, over: Partial<ShuffleMember> = {}): ShuffleMember =>
  ({ id, first_name: first, last_name: last, email: `${id}@x.com`, phone: '555', title: 'CEO', company: 'Acme', linkedin: 'linkedin.com/in/x', ...over })

const members = [mem('greg', 'Greg', 'Lipper'), mem('sam', 'SAM', 'sailors'), mem('ali', 'Ali', 'Nikoopour'), mem('jim', 'Jim', "O'Grady")]

describe('shufflePlayers', () => {
  it('lists foursomes in tee-time order, host first, then by sign-up', () => {
    const events = [ev('e2', '12:25:00'), ev('e1', '12:17:00', 'greg')]
    const regs = [reg('e1', 'ali', '2026-12-02'), reg('e1', 'sam', '2026-12-01'), reg('e2', 'jim', '2026-12-01')]
    const rows = shufflePlayers(events, regs, members)
    expect(rows.map(r => r.name)).toEqual(['Greg Lipper', 'Sam Sailors', 'Ali Nikoopour', "Jim O'Grady"])
    expect(rows.map(r => r.teeTime)).toEqual(['12:17', '12:17', '12:17', '12:25'])
    expect(rows[0]?.host).toBe(true)
  })

  it('uses the confirmed tee time when there is one', () => {
    const rows = shufflePlayers([ev('e1', '12:00:00', null, 'c1', '12:08:00')], [reg('e1', 'sam', 'a')], members)
    expect(rows[0]?.teeTime).toBe('12:08')
  })

  it('leaves out the waitlist and cancellations, and marks late requests', () => {
    const regs = [
      reg('e1', 'sam', 'a', { status: 'waitlisted' }),
      reg('e1', 'ali', 'b', { status: 'cancelled' }),
      reg('e1', 'jim', 'c', { awaiting_confirmation: true }),
    ]
    const rows = shufflePlayers([ev('e1', '12:17:00')], regs, members)
    expect(rows.map(r => [r.name, r.lateRequest])).toEqual([["Jim O'Grady", true]])
  })

  it('lists a member once per venue, and named guests by name only', () => {
    const events = [ev('e1', '12:17:00', 'greg'), ev('e2', '12:25:00', 'greg')]
    const regs = [reg('e2', 'sam', 'a', { guest_names: ['pat jones', ' '] })]
    const rows = shufflePlayers(events, regs, members)
    expect(rows.map(r => r.name)).toEqual(['Greg Lipper', 'Sam Sailors', 'Pat Jones'])
    expect(rows[2]).toMatchObject({ guest: true, email: '', title: '' })
  })

  it('keeps venues apart', () => {
    const rows = shufflePlayers([ev('e1', '12:17:00', 'greg', 'c2'), ev('e2', '12:17:00', 'greg', 'c1')], [], members)
    expect(rows.map(r => r.courseId)).toEqual(['c1', 'c2'])
  })

  it('names a member with no name by their email', () => {
    const rows = shufflePlayers([ev('e1', '12:17:00', 'x')], [], [mem('x', '', '', { email: 'pat@x.com' })])
    expect(rows[0]?.name).toBe('pat@x.com')
  })
})

describe('shuffleTsv / shuffleCsv', () => {
  const rows = shufflePlayers([ev('e1', '12:17:00', 'greg')], [], [mem('greg', 'Greg', 'Lipper', { title: 'Founder\tand\nCEO', company: '=HYPERLINK("x")' })])
  it('pastes one person per line across six columns, with no header', () => {
    const tsv = shuffleTsv(rows)
    expect(tsv.split('\n')).toHaveLength(1)
    expect(tsv.split('\t')).toEqual(['Greg Lipper', 'Founder and CEO', '\'=HYPERLINK("x")', 'linkedin.com/in/x', 'greg@x.com', '555'])
  })
  it('writes a CSV with the sheet’s headers', () => {
    expect(shuffleCsv(rows).split('\r\n')[0]).toBe('Name,Title,Company,LinkedIn,Email,Phone')
  })
})
