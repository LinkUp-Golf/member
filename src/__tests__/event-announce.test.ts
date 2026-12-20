import { describe, it, expect, vi, beforeEach } from 'vitest'

// Who hears about a new event, and how: every active member by push, never by
// email, except at Aviara; and never someone the host keeps out.

import type * as Push from '@/lib/push'

type Row = Record<string, unknown>
const state = vi.hoisted(() => ({ live: true, push: vi.fn(), email: vi.fn() }))
vi.mock('@/lib/calendar/live', () => ({ calendarLive: async () => state.live }))
vi.mock('@/lib/push', async orig => ({ ...(await orig<typeof Push>()), sendPushToMembers: state.push }))
vi.mock('@/lib/email/send', () => ({ sendEmailToMember: state.email, sendEmailToMembers: state.email, sendEmailToAdmins: state.email }))

import { postedWords, type PostedEvent } from '@/lib/events/announce'
import { noticePosted } from '@/lib/events/notify'

let tables: Record<string, Row[]>
let broken: string
const admin = {
  from(table: string) {
    const filters: ((r: Row) => boolean)[] = []
    let single = false
    let range: [number, number] = [0, Infinity]
    const q: Record<string, unknown> = {
      select: () => q,
      order: () => q,
      eq: (k: string, v: unknown) => { filters.push(r => r[k] === v); return q },
      in: (k: string, v: unknown[]) => { filters.push(r => v.includes(r[k])); return q },
      range: (a: number, b: number) => { range = [a, b]; return q },
      single: () => { single = true; return q },
      maybeSingle: () => { single = true; return q },
      then: (ok: (v: unknown) => unknown) => {
        if (table === broken) return Promise.resolve({ data: null, error: { message: 'unreadable' } }).then(ok)
        const hit = (tables[table] ?? []).filter(r => filters.every(f => f(r))).slice(range[0], range[1] + 1)
        return Promise.resolve({ data: single ? hit[0] ?? null : hit, error: null }).then(ok)
      },
    }
    return q
  },
// eslint-disable-next-line @typescript-eslint/no-explicit-any
} as any

const event = (o: Partial<PostedEvent> = {}): PostedEvent => ({ id: 'e1', course_id: 'club', event_date: '2099-01-10', tee_time: '12:08:00', actual_tee_time: null, host_member_id: 'john', ...o })
const told = () => state.push.mock.calls.flatMap(c => c[0] as string[]).sort()

beforeEach(() => {
  broken = ''
  state.live = true
  state.push.mockReset().mockResolvedValue({ sent: 1, failed: 0, cleaned: 0 })
  state.email.mockReset()
  tables = {
    courses: [{ id: 'club', name: 'Fairbanks', timezone: 'America/Los_Angeles', booking_window_days: 60, tee_sheet_synced: false, community: { active: true } }],
    members: [
      ...['john', 'ann', 'wanda', 'will', 'rick'].map(id => ({ id, first_name: id, last_name: 'Smith', membership_status: 'active' })),
      { id: 'gone', membership_status: 'cancelled' },
    ],
    member_profiles: ['john', 'wanda', 'will'].map(id => ({ id, role_title: 'Wealth Manager', business_name: null, industry_category: null })),
  }
})

describe('who is told about a new event', () => {
  it('pushes to every active member but the host, and emails nobody', async () => {
    await noticePosted(admin, [event()])
    expect(told()).toEqual(['ann', 'rick', 'wanda', 'will'])
    expect(state.email).not.toHaveBeenCalled()
  })

  it('leaves out whoever the host keeps out, and keeps anyone they allowed', async () => {
    tables.host_member_restrictions = [{ host_member_id: 'john', member_id: 'rick' }]
    tables.host_exclusions = [{ host_member_id: 'john', industries: [], words: ['wealth manager'] }]
    tables.host_exclusion_exceptions = [{ host_member_id: 'john', member_id: 'will' }]
    await noticePosted(admin, [event()])
    expect(told()).toEqual(['ann', 'will'])
  })

  it('tells nobody when who is kept out can’t be read', async () => {
    broken = 'host_exclusions'
    await noticePosted(admin, [event()])
    expect(state.push).not.toHaveBeenCalled()
  })

  it('says nothing for Aviara, a hidden community, a past date, or before the calendar is live', async () => {
    tables.courses![0]!.tee_sheet_synced = true
    await noticePosted(admin, [event()])
    Object.assign(tables.courses![0]!, { tee_sheet_synced: false, community: { active: false } })
    await noticePosted(admin, [event()])
    tables.courses![0]!.community = { active: true }
    await noticePosted(admin, [event({ event_date: '2020-01-10' })])
    state.live = false
    await noticePosted(admin, [event()])
    expect(state.push).not.toHaveBeenCalled()
  })

  it('sends one notification for a whole series, in groups of a hundred members', async () => {
    tables.members = Array.from({ length: 150 }, (_, i) => ({ id: `m${i}`, membership_status: 'active' }))
    await noticePosted(admin, [event(), event({ id: 'e2', event_date: '2099-01-17' })])
    expect(state.push).toHaveBeenCalledTimes(2)
    expect(new Set(told()).size).toBe(150)
    expect(told()).toHaveLength(150)
  })
})

describe('what it says', () => {
  const o = { venue: 'Fairbanks', hostName: 'John Smith', today: '2026-12-20', bookingWindowDays: 60 }
  it('names the day, time and host', () => {
    expect(postedWords([event({ event_date: '2027-01-20' })], o)).toEqual({
      title: 'New round at Fairbanks',
      body: 'Wednesday, January 20 at 12:08 PM with John Smith. Tap to grab a spot.',
    })
  })
  it('says when sign-ups open for a date too far out to join', () => {
    expect(postedWords([event({ event_date: '2027-02-18' })], o)!.body).toContain('Tap to grab a spot.')
    expect(postedWords([event({ event_date: '2027-02-19' })], o)!.body).toContain('Sign-ups open Monday, December 21.')
  })
  it('sums up a series, counting only dates still ahead', () => {
    const dates = ['2027-01-13', '2026-12-01', '2027-01-06']
    expect(postedWords(dates.map(event_date => event({ event_date, host_member_id: null })), { ...o, hostName: null })).toEqual({
      title: '2 new rounds at Fairbanks',
      body: 'Wednesday, January 6 to Wednesday, January 13. Tap to grab a spot.',
    })
  })
})
