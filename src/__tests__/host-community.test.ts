import { describe, it, expect } from 'vitest'
import { communitiesFromTags, venueInHostCommunities } from '@/lib/hosts/community'

const ids = new Map([['san-diego', 'sd-id']])

describe('host communities', () => {
  it('reads the community from host-<community>', () => {
    expect(communitiesFromTags(['member-active-SD', 'host-san diego'], ids)).toEqual(['sd-id'])
  })

  it('names none for the old host tag, which limits nothing', () => {
    expect(communitiesFromTags(['host'], ids)).toBeNull()
    expect(venueInHostCommunities('anywhere', null)).toBe(true)
  })

  it('keeps a host to venues in their community', () => {
    expect(venueInHostCommunities('sd-id', ['sd-id'])).toBe(true)
    expect(venueInHostCommunities('oc-id', ['sd-id'])).toBe(false)
    expect(venueInHostCommunities(null, ['sd-id'])).toBe(false)
  })
})
