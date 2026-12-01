import { describe, it, expect } from 'vitest'
import {
  adminScope,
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
  withinScope,
  type Actor,
} from '@/lib/communities/permissions'

const SD = 'san-diego'
const LA = 'los-angeles'
const aviara = { id: 'aviara', community_id: SD }
const torrey = { id: 'torrey', community_id: SD }
const riviera = { id: 'riviera', community_id: LA }
const orphan = { id: 'orphan', community_id: null }

const admin: Actor = { memberId: 'a', isAdmin: true, captainOf: [], hostVenueIds: [] }
const captain: Actor = { memberId: 'greg', isAdmin: false, captainOf: [SD], hostVenueIds: [] }
const host: Actor = { memberId: 'jim', isAdmin: false, captainOf: [], hostVenueIds: ['aviara'] }
const member: Actor = { memberId: 'm', isAdmin: false, captainOf: [], hostVenueIds: [] }

describe('admins', () => {
  it('act in every community, at every venue', () => {
    for (const v of [aviara, riviera, orphan]) {
      expect(canManageEventsAt(admin, v)).toBe(true)
      expect(canApproveVenue(admin, v)).toBe(true)
      expect(canApproveHostAt(admin, v)).toBe(true)
    }
    expect(adminScope(admin)).toBe('all')
  })
})

describe('a Captain', () => {
  it('runs their own community and no other', () => {
    expect(canManageCommunity(captain, SD)).toBe(true)
    expect(canManageCommunity(captain, LA)).toBe(false)
    expect(canManageCommunity(captain, null)).toBe(false)
  })

  it('manages events at any of its venues, and approves its venues and hosts', () => {
    expect(canManageEventsAt(captain, aviara)).toBe(true)
    expect(canManageEventsAt(captain, torrey)).toBe(true)
    expect(canApproveVenue(captain, torrey)).toBe(true)
    expect(canApproveHostAt(captain, aviara)).toBe(true)
  })

  it('does nothing in another community', () => {
    expect(canManageEventsAt(captain, riviera)).toBe(false)
    expect(canApproveVenue(captain, riviera)).toBe(false)
    expect(canApproveHostAt(captain, riviera)).toBe(false)
  })

  it('opens the admin module scoped to their community', () => {
    expect(canOpenAdmin(captain)).toBe(true)
    expect(adminScope(captain)).toEqual([SD])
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

  it('leaves the players to admins and the Captain', () => {
    expect(canManagePlayers(host, aviara)).toBe(false)
    expect(canManagePlayers(captain, aviara)).toBe(true)
    expect(canManagePlayers(admin, orphan)).toBe(true)
  })

  it('names only themselves as host, even where others are approved', () => {
    expect(namedHostProblem(host, aviara, 'jim', ['jim', 'greg'])).toBeNull()
    expect(namedHostProblem(host, aviara, 'greg', ['jim', 'greg'])).not.toBeNull()
    expect(namedHostProblem(host, aviara, 'greg', ['jim', 'greg'], 'greg')).not.toBeNull()
    expect(namedHostProblem(host, aviara, null, ['jim'])).not.toBeNull()
  })

  it("can't post or change a past event", () => {
    expect(isPastForHost(host, aviara, '2026-11-29', '2026-11-30')).toBe(true)
    expect(isPastForHost(host, aviara, '2026-11-30', '2026-11-30')).toBe(false)
    expect(isPastForHost(captain, aviara, '2026-11-29', '2026-11-30')).toBe(false)
    expect(isPastForHost(admin, orphan, '2026-11-29', '2026-11-30')).toBe(false)
  })

  it('approves nothing and has no admin module', () => {
    expect(canApproveVenue(host, aviara)).toBe(false)
    expect(canApproveHostAt(host, aviara)).toBe(false)
    expect(canOpenAdmin(host)).toBe(false)
  })
})

describe('naming a host, for admins and the Captain', () => {
  it('takes nobody, an approved host, or whoever already hosts it', () => {
    for (const actor of [admin, captain]) {
      expect(namedHostProblem(actor, aviara, null, [])).toBeNull()
      expect(namedHostProblem(actor, aviara, 'jim', ['jim'])).toBeNull()
      expect(namedHostProblem(actor, aviara, 'old', ['jim'], 'old')).toBeNull()
      expect(namedHostProblem(actor, aviara, 'm', ['jim'], 'old')).not.toBeNull()
    }
  })

  it('holds the Captain to their own community', () => {
    expect(namedHostProblem(captain, riviera, 'jim', ['jim'])).not.toBeNull()
  })
})

describe('a member', () => {
  it('can do none of it', () => {
    expect(canManageEventsAt(member, aviara)).toBe(false)
    expect(canOpenAdmin(member)).toBe(false)
    expect(adminScope(member)).toEqual([])
  })
})

describe('withinScope', () => {
  const rows = [aviara, riviera, orphan]
  it('keeps everything for an admin, and a Captain only their community', () => {
    expect(withinScope(rows, 'all')).toHaveLength(3)
    expect(withinScope(rows, [SD]).map(r => r.id)).toEqual(['aviara'])
    expect(withinScope(rows, [])).toEqual([])
  })
})
