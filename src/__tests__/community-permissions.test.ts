import { describe, it, expect } from 'vitest'
import {
  canApproveHostAt,
  canApproveVenue,
  canEditEvent,
  canManageCommunity,
  canManageEventsAt,
  canManagePlayers,
  canOpenAdmin,
  isPastForHost,
  namedHostProblem,
  venuesForEvents,
  type Actor,
} from '@/lib/communities/permissions'

const aviara = { id: 'aviara', community_id: 'san-diego' }
const torrey = { id: 'torrey', community_id: 'san-diego' }
const riviera = { id: 'riviera', community_id: 'orange-county' }
const orphan = { id: 'orphan', community_id: null }

const admin: Actor = { memberId: 'a', isAdmin: true, hostVenueIds: [] }
// Greg, since the host model: an admin who also hosts at Aviara.
const adminHost: Actor = { memberId: 'greg', isAdmin: true, hostVenueIds: ['aviara'] }
const host: Actor = { memberId: 'jim', isAdmin: false, hostVenueIds: ['aviara'] }
const member: Actor = { memberId: 'm', isAdmin: false, hostVenueIds: [] }

describe('admins', () => {
  it('act in every community, at every venue', () => {
    for (const v of [aviara, riviera, orphan]) expect(canManageEventsAt(admin, v)).toBe(true)
    expect(canManageCommunity(admin)).toBe(true)
    expect(canApproveVenue(admin)).toBe(true)
    expect(canApproveHostAt(admin)).toBe(true)
    expect(canOpenAdmin(admin)).toBe(true)
  })

  it('keep every right when they also host', () => {
    expect(canEditEvent(adminHost, riviera, { host_member_id: 'jim' })).toBe(true)
    expect(canManagePlayers(adminHost)).toBe(true)
    expect(isPastForHost(adminHost, '2026-11-29', '2026-11-30')).toBe(false)
  })
})

describe('there is no Captain', () => {
  it('gives a host who is not an admin no community rights', () => {
    expect(canManageCommunity(host)).toBe(false)
    expect(canApproveVenue(host)).toBe(false)
    expect(canApproveHostAt(host)).toBe(false)
    expect(canOpenAdmin(host)).toBe(false)
  })
})

describe('a Host', () => {
  it('posts events only at their approved venues', () => {
    expect(canManageEventsAt(host, aviara)).toBe(true)
    expect(canManageEventsAt(host, torrey)).toBe(false)
    expect(venuesForEvents(host, [aviara, torrey, riviera]).map(v => v.id)).toEqual(['aviara'])
  })

  it('changes only the events they host, and only at their venues', () => {
    expect(canEditEvent(host, aviara, { host_member_id: 'jim' })).toBe(true)
    expect(canEditEvent(host, aviara, { host_member_id: 'greg' })).toBe(false)
    expect(canEditEvent(host, aviara, { host_member_id: null })).toBe(false)
    // Named on an event at a venue that was taken away from them.
    expect(canEditEvent(host, torrey, { host_member_id: 'jim' })).toBe(false)
    expect(canEditEvent(member, aviara, { host_member_id: 'm' })).toBe(false)
  })

  it('leaves the players to admins', () => {
    expect(canManagePlayers(host)).toBe(false)
    expect(canManagePlayers(admin)).toBe(true)
  })

  it('names only themselves as host, even where others are approved', () => {
    expect(namedHostProblem(host, 'jim', ['jim', 'greg'])).toBeNull()
    expect(namedHostProblem(host, 'greg', ['jim', 'greg'])).not.toBeNull()
    expect(namedHostProblem(host, 'greg', ['jim', 'greg'], 'greg')).not.toBeNull()
    expect(namedHostProblem(host, null, ['jim'])).not.toBeNull()
  })

  it("can't post or change a past event", () => {
    expect(isPastForHost(host, '2026-11-29', '2026-11-30')).toBe(true)
    expect(isPastForHost(host, '2026-11-30', '2026-11-30')).toBe(false)
    expect(isPastForHost(admin, '2026-11-29', '2026-11-30')).toBe(false)
  })
})

describe('naming a host, for admins', () => {
  it('takes nobody, an approved host, or whoever already hosts it', () => {
    expect(namedHostProblem(admin, null, [])).toBeNull()
    expect(namedHostProblem(admin, 'jim', ['jim'])).toBeNull()
    expect(namedHostProblem(admin, 'old', ['jim'], 'old')).toBeNull()
    expect(namedHostProblem(admin, 'm', ['jim'], 'old')).not.toBeNull()
  })
})

describe('a member', () => {
  it('can do none of it', () => {
    expect(canManageEventsAt(member, aviara)).toBe(false)
    expect(canOpenAdmin(member)).toBe(false)
  })
})
