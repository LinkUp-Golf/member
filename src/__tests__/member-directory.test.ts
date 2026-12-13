import { describe, it, expect } from 'vitest'
import { hasName, holdsCommunityMembership, listedInDirectory } from '@/lib/members/directory'

describe('hasName', () => {
  it('lists anyone with a first or last name', () => {
    expect(hasName({ first_name: 'Greg', last_name: 'Lipper' })).toBe(true)
    expect(hasName({ first_name: '', last_name: 'Lipper' })).toBe(true)
    expect(hasName({ first_name: 'Greg', last_name: null })).toBe(true)
  })

  it('leaves out a member with no name at all', () => {
    expect(hasName({ first_name: '', last_name: '' })).toBe(false)
    expect(hasName({ first_name: '  ', last_name: null })).toBe(false)
    expect(hasName({})).toBe(false)
  })
})

describe('holdsCommunityMembership', () => {
  const SD = 'member-active-SD'

  it('lists a member carrying the community tag, whatever its case', () => {
    expect(holdsCommunityMembership({ ghl_tags: ['member-active-sd'] }, SD)).toBe(true)
    expect(holdsCommunityMembership({ ghl_tags: [' Member-Active-SD '] }, SD)).toBe(true)
  })

  it('leaves out someone whose community tag was removed, whatever old tags they keep', () => {
    // Bill King, 2026-12-03
    expect(holdsCommunityMembership({ ghl_tags: ['cxo host', 'nbd client', 'avi email-1'] }, SD)).toBe(false)
    expect(holdsCommunityMembership({ ghl_tags: ['avi member', 'avi member - active'] }, SD)).toBe(false)
    expect(holdsCommunityMembership({ ghl_tags: ['member-guest'] }, SD)).toBe(false)
    expect(holdsCommunityMembership({ ghl_tags: null }, SD)).toBe(false)
  })

  it('with no community tag set, any membership tag counts and guests are still left out', () => {
    expect(holdsCommunityMembership({ ghl_tags: ['avi member - active'] }, null)).toBe(true)
    expect(holdsCommunityMembership({ ghl_tags: ['member-active-sd'] }, '  ')).toBe(true)
    expect(holdsCommunityMembership({ ghl_tags: ['nbd client'] }, null)).toBe(false)
    expect(holdsCommunityMembership({ ghl_tags: ['member-guest'] }, undefined)).toBe(false)
  })
})

describe('listedInDirectory', () => {
  it('needs both a name and the community tag', () => {
    expect(listedInDirectory({ first_name: 'Ann', last_name: 'Lee', ghl_tags: ['member-active-SD'] }, 'member-active-SD')).toBe(true)
    expect(listedInDirectory({ first_name: '', last_name: '', ghl_tags: ['member-active-SD'] }, 'member-active-SD')).toBe(false)
    expect(listedInDirectory({ first_name: 'Bill', last_name: 'King', ghl_tags: ['nbd client'] }, 'member-active-SD')).toBe(false)
  })
})

describe('hosts in the directory (Greg, 2026-12-12)', () => {
  const host = { first_name: 'Hal', last_name: 'Host', ghl_tags: ['host-san diego'] }

  it('lists a host in their own community', () => {
    expect(holdsCommunityMembership(host, 'member-active-SD', 'san-diego')).toBe(true)
    expect(listedInDirectory(host, 'member-active-SD', 'san-diego')).toBe(true)
  })

  it('does not list them in another community', () => {
    expect(listedInDirectory(host, 'member-active-oc', 'orange-county')).toBe(false)
  })

  it('does not list a host by the old community-less tag', () => {
    expect(listedInDirectory({ ...host, ghl_tags: ['host'] }, 'member-active-SD', 'san-diego')).toBe(false)
  })
})
