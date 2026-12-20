import { describe, it, expect, vi, beforeEach } from 'vitest'
import { NextRequest } from 'next/server'

// The wiring of the Host rules into the event routes: the rules themselves are
// community-permissions.test.ts. A refusal must come before anything is written.

const HOST = '3f2504e0-4f89-11d3-9a0c-0305e82c3301'
const OTHER = '3f2504e0-4f89-11d3-9a0c-0305e82c3302'
const VENUE = '3f2504e0-4f89-11d3-9a0c-0305e82c3303'
const EVENT = '3f2504e0-4f89-11d3-9a0c-0305e82c3304'

const state = vi.hoisted(() => ({
  actor: { memberId: '', isAdmin: false, hostVenueIds: [] as string[] },
  event: {} as Record<string, unknown>,
  writes: [] as unknown[],
  posted: vi.fn(),
}))

vi.mock('@/lib/auth/with-auth', () => ({
  withAuth: (h: (req: NextRequest, ctx: unknown) => unknown) => (req: NextRequest) => h(req, { memberId: state.actor.memberId, isAdmin: state.actor.isAdmin }),
}))
vi.mock('@/lib/communities/actor', () => ({ loadActor: async () => state.actor }))
vi.mock('@/lib/events/notify', () => ({ noticePosted: state.posted, noticeCancelled: vi.fn(), noticeEdited: vi.fn(), noticeSlotOpen: vi.fn(), noticeJoined: vi.fn(), noticeGuestsAnswered: vi.fn(), noticeRequestAnswered: vi.fn(), noticeRosterChanged: vi.fn() }))
vi.mock('@/lib/events/join', () => ({ loadEventForJoin: vi.fn(), answerLateRequest: vi.fn(), answerGuestRequest: async () => ({ ok: true, value: { id: 'r', guests: ['Al'] } }), EVENT_ACTION_MESSAGES: {} }))
vi.mock('@/lib/events/manage', async () => ({
  hostOptionsByVenue: async () => ({ [VENUE]: [{ id: HOST, name: 'Host' }] }),
  manageableVenues: async () => [],
  leadHosts: async () => new Map(),
  memberNames: async () => new Map(),
}))
vi.mock('@/lib/supabase-server', () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const row = table === 'courses' ? { id: VENUE, name: 'Club', community_id: 'sd', timezone: 'America/Los_Angeles', max_players_per_day: 15, approval_status: 'active' } : state.event
      const result = { data: row, error: null, count: 0 }
      const chain: Record<string, unknown> = {}
      for (const m of ['select', 'eq', 'neq', 'order']) chain[m] = () => chain
      for (const m of ['insert', 'update']) chain[m] = (v: unknown) => { state.writes.push([table, v]); return chain }
      chain.maybeSingle = chain.single = async () => result
      chain.then = (f: (r: unknown) => unknown) => Promise.resolve(result).then(f)
      return chain
    },
  }),
}))

import { POST } from '@/app/api/calendar/manage/route'
import { PATCH, DELETE } from '@/app/api/calendar/manage/[id]/route'
import { DELETE as REMOVE_PLAYER, PATCH as ANSWER } from '@/app/api/calendar/manage/[id]/members/route'

const call = async (handler: unknown, path: string, method: string, body?: unknown) => {
  const req = new NextRequest(`http://localhost${path}`, { method, ...(body ? { body: JSON.stringify(body) } : {}) })
  return ((await (handler as (r: NextRequest) => Promise<Response>)(req)).status)
}
const input = { kind: 'single', course_id: VENUE, event_date: '2099-01-10', tee_time: '13:30', foursomes: 1, price: '', host_member_id: HOST }
const one = `/api/calendar/manage/${EVENT}`

beforeEach(() => {
  state.actor = { memberId: HOST, isAdmin: false, hostVenueIds: [VENUE] }
  state.event = { id: EVENT, course_id: VENUE, event_date: '2099-01-10', tee_time: '13:30:00', actual_tee_time: null, foursomes: 1, price: null, host_member_id: HOST, confirmed_with_course: false, status: 'scheduled' }
  state.writes = []
  state.posted.mockClear()
})

describe('a Host posting', () => {
  it('may post an event they host', async () => {
    expect(await call(POST, '/api/calendar/manage', 'POST', input)).toBe(200)
    expect(state.writes).toHaveLength(1)
    expect(state.posted).toHaveBeenCalledTimes(1)
  })

  it('may not name anyone else, nobody, a past date or another venue', async () => {
    expect(await call(POST, '/api/calendar/manage', 'POST', { ...input, host_member_id: OTHER })).toBe(403)
    expect(await call(POST, '/api/calendar/manage', 'POST', { ...input, host_member_id: '' })).toBe(403)
    expect(await call(POST, '/api/calendar/manage', 'POST', { ...input, event_date: '2020-01-10' })).toBe(400)
    const series = { kind: 'series', course_id: VENUE, start_date: '2099-01-10', end_date: '2099-01-20', weekdays: [1], tee_time: '13:30', foursomes: 1, host_member_id: OTHER }
    expect(await call(POST, '/api/calendar/manage', 'POST', series)).toBe(403)
    state.actor.hostVenueIds = []
    expect(await call(POST, '/api/calendar/manage', 'POST', input)).toBe(403)
    expect(state.writes).toEqual([])
    expect(state.posted).not.toHaveBeenCalled()
  })
})

describe('a Host changing an event', () => {
  it('may edit and cancel their own', async () => {
    expect(await call(PATCH, one, 'PATCH', { price: 150, host_member_id: HOST })).toBe(200)
    expect(await call(DELETE, one, 'DELETE')).toBe(200)
  })

  it('may answer a guest request on their own event only, never a late booking', async () => {
    const answer = (guests: boolean) => call(ANSWER, `${one}/members`, 'PATCH', { member_id: OTHER, decision: 'confirm', guests })
    expect(await answer(true)).toBe(200)
    expect(await answer(false)).toBe(403)
    state.event.host_member_id = OTHER
    expect(await answer(true)).toBe(403)
  })

  it("may not touch another host's, a past one, or hand theirs over", async () => {
    expect(await call(PATCH, one, 'PATCH', { host_member_id: OTHER })).toBe(403)
    expect(await call(PATCH, one, 'PATCH', { event_date: '2020-01-10' })).toBe(400)
    state.event.host_member_id = OTHER
    expect(await call(PATCH, one, 'PATCH', { price: 1 })).toBe(403)
    expect(await call(DELETE, one, 'DELETE')).toBe(403)
    state.event.host_member_id = HOST
    state.event.event_date = '2020-01-10'
    expect(await call(DELETE, one, 'DELETE')).toBe(409)
    expect(state.writes).toEqual([])
  })

  it('may not remove a player', async () => {
    expect(await call(REMOVE_PLAYER, `${one}/members?member_id=${OTHER}`, 'DELETE')).toBe(403)
    expect(state.writes).toEqual([])
  })
})

describe('an admin', () => {
  it('names only an approved host, and may leave an event without one', async () => {
    state.actor = { memberId: 'admin', isAdmin: true, hostVenueIds: [] }
    expect(await call(POST, '/api/calendar/manage', 'POST', { ...input, host_member_id: OTHER })).toBe(403)
    expect(await call(POST, '/api/calendar/manage', 'POST', { ...input, host_member_id: '' })).toBe(200)
    expect(await call(POST, '/api/calendar/manage', 'POST', input)).toBe(200)
  })
})
