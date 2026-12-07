import { describe, it, expect } from 'vitest'
import { isHiddenFrom, likelyCompetitor, newMemberLine, reviewOrder, visibleEvents, type ReviewPerson, type ViewerRestrictions } from '@/lib/hosts/restrictions'

const viewer = (over: Partial<ViewerRestrictions> = {}): ViewerRestrictions => ({
  isAdmin: false, restrictedBy: new Set(['bob']), onEventIds: new Set(), ...over,
})
const bobs = { id: 'e1', host_member_id: 'bob' }
const gregs = { id: 'e2', host_member_id: 'greg' }
const noHost = { id: 'e3', host_member_id: null }

describe('who sees an event', () => {
  it('hides a host’s events from a member they restricted, and nothing else', () => {
    expect(isHiddenFrom(bobs, viewer())).toBe(true)
    expect(isHiddenFrom(gregs, viewer())).toBe(false)
    expect(isHiddenFrom(noHost, viewer())).toBe(false)
    expect(visibleEvents([bobs, gregs, noHost], viewer()).map(e => e.id)).toEqual(['e2', 'e3'])
  })

  it('keeps an event visible to a member already on it', () => {
    expect(isHiddenFrom(bobs, viewer({ onEventIds: new Set(['e1']) }))).toBe(false)
  })

  it('never hides anything from an admin', () => {
    expect(isHiddenFrom(bobs, viewer({ isAdmin: true }))).toBe(false)
  })
})

const person = (id: string, over: Partial<ReviewPerson> = {}): ReviewPerson => ({
  id, name: id, title: '', company: '', industry: '', linkedin: '', ...over,
})

describe('likely competitors', () => {
  const host = person('bob', { title: 'Private Wealth Advisor', industry: 'Wealth Management' })

  it('matches the same industry, whatever the title', () => {
    expect(likelyCompetitor(host, person('a', { industry: 'wealth management ' }))).toBe(true)
  })

  it('matches a title sharing a word that says what they do', () => {
    expect(likelyCompetitor(host, person('a', { title: 'Wealth Manager' }))).toBe(true)
    expect(likelyCompetitor(host, person('a', { title: 'Financial Advisor' }))).toBe(true)
  })

  it('ignores words every title shares', () => {
    const owner = person('o', { title: 'Owner and President' })
    expect(likelyCompetitor(owner, person('a', { title: 'President, Owner' }))).toBe(false)
    expect(likelyCompetitor(host, person('a', { title: 'Senior Partner', industry: 'Legal Services' }))).toBe(false)
  })

  it('lists likely ones first, each by name, without the host', () => {
    const list = reviewOrder(host, [person('Zed', { title: 'Wealth Manager' }), person('Amy'), person('bob'), person('Abe', { industry: 'Wealth Management' })])
    expect(list.map(p => [p.id, p.likely])).toEqual([['Abe', true], ['Zed', true], ['Amy', false]])
  })
})

describe('newMemberLine', () => {
  it('adds title and company where we hold them', () => {
    expect(newMemberLine({ name: 'Dana Lee', title: 'Wealth Advisor', company: 'Acme' })).toBe('Dana Lee (Wealth Advisor, Acme)')
    expect(newMemberLine({ name: 'Dana Lee', title: '', company: 'Acme' })).toBe('Dana Lee (Acme)')
    expect(newMemberLine({ name: 'Dana Lee', title: '', company: '' })).toBe('Dana Lee')
  })
})
