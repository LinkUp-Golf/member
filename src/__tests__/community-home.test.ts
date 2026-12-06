import { describe, it, expect } from 'vitest'
import { homeCommunity } from '@/lib/communities/home'
import { inCommunity } from '@/hooks/useCommunity'

const list = [
  { id: 'oc', membership_tag: 'member-active-OC' },
  { id: 'sd', membership_tag: 'member-active-SD' },
]

describe('homeCommunity', () => {
  it('is the home course’s community first', () => {
    expect(homeCommunity(list, 'sd', ['member-active-OC'])).toBe('sd')
  })

  it('then the community whose tag they carry, ignoring case', () => {
    expect(homeCommunity(list, null, ['MEMBER-ACTIVE-sd'])).toBe('sd')
  })

  it('then the first, and null with none', () => {
    expect(homeCommunity(list, 'gone', [])).toBe('oc')
    expect(homeCommunity([], null, [])).toBeNull()
  })
})

describe('inCommunity', () => {
  it('keeps only the community shown when there is a choice', () => {
    expect(inCommunity('sd', 'sd', true)).toBe(true)
    expect(inCommunity('oc', 'sd', true)).toBe(false)
  })

  it('keeps a venue with no community, and everything with no choice', () => {
    expect(inCommunity(null, 'sd', true)).toBe(true)
    expect(inCommunity('oc', 'sd', false)).toBe(true)
  })
})
