import { describe, it, expect } from 'vitest'
import { exclusionReason, hostsExcluding, isKeptOut, parseExclusions, tidyExclusionWord, EXCLUDABLE_INDUSTRIES, type ExclusionSubject } from '@/lib/hosts/exclusions'
import { suggestedExclusionWords } from '@/lib/hosts/restrictions'

const member = (over: Partial<ExclusionSubject> = {}): ExclusionSubject => ({ title: '', company: '', industry: '', ...over })
const words = (...w: string[]) => ({ industries: [], words: w })

describe('who an exclusion matches', () => {
  it('matches the profile industry exactly', () => {
    const rule = { industries: ['Financial Services'], words: [] }
    expect(exclusionReason(rule, member({ industry: 'Financial Services' }))).toBe('Financial Services')
    expect(exclusionReason(rule, member({ industry: 'Insurance' }))).toBeNull()
    expect(exclusionReason(rule, member({ title: 'Financial Services Lead' }))).toBeNull()
  })

  it('finds a job in any form of its words', () => {
    for (const title of ['Wealth Manager', 'Private Wealth Management', 'WEALTH MANAGERS', 'Managing Director, Wealth'])
      expect(exclusionReason(words('wealth manager'), member({ title })), title).toBe('wealth manager')
    for (const title of ['Financial Adviser', 'Financial Advisory'])
      expect(exclusionReason(words('financial advisor'), member({ title })), title).toBe('financial advisor')
    expect(exclusionReason(words('accounting'), member({ title: 'Accountant' }))).toBe('accounting')
    expect(exclusionReason(words('CPA'), member({ title: 'C.P.A.' }))).toBe('CPA')
  })

  it('needs every word, across title and company', () => {
    expect(exclusionReason(words('wealth manager'), member({ title: 'Office Manager', company: 'Acme Homes' }))).toBeNull()
    expect(exclusionReason(words('wealth manager'), member({ title: 'Manager', company: 'Acme Wealth' }))).toBe('wealth manager')
    expect(exclusionReason(words('wealth'), member({ title: 'Partner', company: 'Acme Wealth Partners' }))).toBe('wealth')
  })

  it('matches whole words only, and nobody with nothing on file', () => {
    expect(exclusionReason(words('it'), member({ title: 'Recruiter', company: 'Capital Unity' }))).toBeNull()
    expect(exclusionReason(words('law'), member({ title: 'Lawn care' }))).toBeNull()
    expect(exclusionReason({ industries: ['Insurance'], words: ['wealth'] }, member())).toBeNull()
  })
})

describe('the host’s own choice', () => {
  it('wins over the exclusion both ways', () => {
    expect(isKeptOut('allowed', 'wealth')).toBe(false)
    expect(isKeptOut('restricted', null)).toBe(true)
    expect(isKeptOut(null, 'wealth')).toBe(true)
    expect(isKeptOut(null, null)).toBe(false)
  })
})

describe('hostsExcluding', () => {
  const rules = [{ host_member_id: 'john', ...words('wealth') }, { host_member_id: 'ken', ...words('insurance') }]
  const wealth = member({ title: 'Wealth Advisor' })

  it('names only the hosts whose rule matches', () => {
    expect(hostsExcluding('m1', wealth, rules, new Set())).toEqual(['john'])
  })
  it('never hides a host’s own events from them', () => {
    expect(hostsExcluding('john', wealth, rules, new Set())).toEqual([])
  })
  it('leaves out a host who allowed the member', () => {
    expect(hostsExcluding('m1', wealth, rules, new Set(['john']))).toEqual([])
  })
})

describe('parseExclusions', () => {
  it('tidies and de-duplicates', () => {
    expect(parseExclusions({ industries: ['Insurance', 'Insurance'], words: ['  wealth   manager ', 'Wealth Manager'] }))
      .toEqual({ ok: true, value: { industries: ['Insurance'], words: ['wealth manager'] } })
  })
  it('refuses anything that isn’t a job or a listed industry', () => {
    expect(parseExclusions({ industries: ['Other'], words: [] }).ok).toBe(false)
    expect(parseExclusions({ industries: [], words: ['—'] }).ok).toBe(false)
    expect(parseExclusions({ industries: [], words: ['x'.repeat(41)] }).ok).toBe(false)
    expect(parseExclusions({ industries: [], words: Array.from({ length: 21 }, (_, i) => `job ${i}`) }).ok).toBe(false)
    expect(parseExclusions({ industries: [] }).ok).toBe(false)
    expect(parseExclusions(null).ok).toBe(false)
  })
  it('accepts an empty set, which lifts them all', () => {
    expect(parseExclusions({ industries: [], words: [] })).toEqual({ ok: true, value: { industries: [], words: [] } })
  })
  it('ignores words that match nothing', () => {
    expect(tidyExclusionWord(' the ')).toBe('')
    expect(tidyExclusionWord('HR')).toBe('HR')
    expect(EXCLUDABLE_INDUSTRIES).not.toContain('Other')
  })
})

describe('suggestedExclusionWords', () => {
  it('offers what the host’s own title says they do', () => {
    expect(suggestedExclusionWords('Managing Director, Private Wealth')).toEqual(['wealth'])
    expect(suggestedExclusionWords('Owner & CEO')).toEqual([])
  })
})
