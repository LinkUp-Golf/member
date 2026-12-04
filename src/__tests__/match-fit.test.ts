// Curated Introductions Phase 3 piece 3: matching from the AI's reading
// (src/lib/matching/reading/fit.ts). These tests are the spec for who is
// ruled out and why.

import { describe, expect, it } from 'vitest'
import {
  AROUND_MY_AGE_YEARS,
  ageOn,
  businessFit,
  factsFromReading,
  factsFromSurvey,
  fitChips,
  meetsRequests,
  mutualRequests,
  pairFit,
  type BaseFacts,
  type MatchFacts,
} from '@/lib/matching/reading/fit'
import type { Category, MatchReading } from '@/lib/matching/reading/rules'
import { toMatchProfile } from '@/lib/matching/survey'

const NOW = new Date('2026-12-03T12:00:00Z')

const CATS: Category[] = [
  { id: 'i-re', kind: 'industry', label: 'Real Estate', key: 'real estate', merged_into: null, legacy_value: 'Real Estate' },
  { id: 'i-fin', kind: 'industry', label: 'Finance', key: 'finance', merged_into: null, legacy_value: 'Finance' },
  { id: 'i-fin2', kind: 'industry', label: 'Financial Services', key: 'financial services', merged_into: 'i-fin', legacy_value: null },
  { id: 'r-founder', kind: 'role', label: 'Founder / Owner / CEO', key: 'founder owner ceo', merged_into: null, legacy_value: 'founder' },
]

function base(over: Partial<BaseFacts> = {}): BaseFacts {
  return {
    id: 'a', firstName: 'Alex', gender: 'male', dateOfBirth: '1975-06-01', handicap: 12,
    hobbies: null, nonprofits: [], lastSignIn: '2026-12-01T00:00:00Z', ...over,
  }
}

function reading(over: Partial<MatchReading> = {}, golf: Partial<MatchReading['golf']> = {}): MatchReading {
  return {
    business_summary: '', wants_summary: '', personal: '',
    own: { industries: [], roles: [], seniority: [] },
    wants: { industries: [], roles: [], seniority: [] },
    golf: {
      handicap: null, pace: 'unknown', attitude: 'unknown', rules: 'unknown', notes: '',
      habits: { cigars: 'unknown', cigarettes: 'unknown', marijuana: 'unknown', alcohol: 'unknown', music: 'unknown' },
      ...golf,
    },
    gender_request: { kind: 'none', quote: '' },
    age_request: { kind: 'none', min: null, max: null, quote: '' },
    dealbreakers: [], rules_out: [], soft_preferences: [], sensitive_mentions: [], uncertain: [],
    ...over,
  }
}

const facts = (b: Partial<BaseFacts>, r: Partial<MatchReading> = {}, g: Partial<MatchReading['golf']> = {}): MatchFacts =>
  factsFromReading(base(b), reading(r, g), CATS, NOW)

describe('ageOn', () => {
  it('counts birthdays', () => {
    expect(ageOn('1975-12-03', NOW)).toBe(51)
    expect(ageOn('1975-12-04', NOW)).toBe(50)
    expect(ageOn(null, NOW)).toBeNull()
    expect(ageOn('not a date', NOW)).toBeNull()
  })
})

describe('gender requests (Greg, 2026-12-03: respected against private gender)', () => {
  it('"men" rules out women and members who have not said', () => {
    const seeker = facts({ id: 's' }, { gender_request: { kind: 'men', quote: 'men only' } })
    expect(meetsRequests(seeker, facts({ gender: 'male' })).ok).toBe(true)
    expect(meetsRequests(seeker, facts({ gender: 'female' })).ok).toBe(false)
    expect(meetsRequests(seeker, facts({ gender: null })).ok).toBe(false)
    expect(meetsRequests(seeker, facts({ gender: 'prefer_not' })).ok).toBe(false)
  })
  it('"same as me" needs both genders known', () => {
    const seeker = facts({ gender: 'female' }, { gender_request: { kind: 'same_as_me', quote: '' } })
    expect(meetsRequests(seeker, facts({ gender: 'female' })).ok).toBe(true)
    expect(meetsRequests(seeker, facts({ gender: 'male' })).ok).toBe(false)
    const unknown = facts({ gender: null }, { gender_request: { kind: 'same_as_me', quote: '' } })
    expect(meetsRequests(unknown, facts({ gender: null })).ok).toBe(false)
  })
  it('is checked both ways', () => {
    const woman = facts({ gender: 'female' })
    const wantsMen = facts({ gender: 'male' }, { gender_request: { kind: 'men', quote: '' } })
    expect(mutualRequests(woman, wantsMen).ok).toBe(false)
    expect(mutualRequests(wantsMen, woman).ok).toBe(false)
  })
  it('"unclear" rules nobody out but is flagged with the words', () => {
    const seeker = facts({}, { gender_request: { kind: 'unclear', quote: 'the guys' } })
    const r = meetsRequests(seeker, facts({ gender: 'female' }))
    expect(r.ok).toBe(true)
    expect(r.flags[0]).toContain('"the guys"')
  })
})

describe('age requests', () => {
  it(`"around my age" is within ${AROUND_MY_AGE_YEARS} years`, () => {
    const seeker = facts({ dateOfBirth: '1975-01-01' }, { age_request: { kind: 'around_mine', min: null, max: null, quote: '' } })
    expect(meetsRequests(seeker, facts({ dateOfBirth: '1984-01-01' })).ok).toBe(true)
    expect(meetsRequests(seeker, facts({ dateOfBirth: '1990-01-01' })).ok).toBe(false)
    expect(meetsRequests(seeker, facts({ dateOfBirth: null })).ok).toBe(false)
  })
  it('a range is inclusive and open-ended where a bound is missing', () => {
    const seeker = facts({}, { age_request: { kind: 'range', min: 40, max: null, quote: '' } })
    expect(meetsRequests(seeker, facts({ dateOfBirth: '1986-12-03' })).ok).toBe(true) // 40
    expect(meetsRequests(seeker, facts({ dateOfBirth: '1990-01-01' })).ok).toBe(false)
  })
})

describe('what a member rules out', () => {
  const noSmoking = facts({ id: 's', firstName: 'Sam' }, { rules_out: ['cigars', 'cigarettes', 'marijuana'] })
  it('a "yes" rules them out', () => {
    expect(meetsRequests(noSmoking, facts({}, {}, { habits: { cigars: 'yes', cigarettes: 'no', marijuana: 'no', alcohol: 'unknown', music: 'unknown' } })).ok).toBe(false)
  })
  it('"no" passes cleanly', () => {
    const r = meetsRequests(noSmoking, facts({}, {}, { habits: { cigars: 'no', cigarettes: 'no', marijuana: 'no', alcohol: 'yes', music: 'yes' } }))
    expect(r).toEqual({ ok: true, unchecked: [], flags: [] })
  })
  it('"not said" passes but is listed for the admin', () => {
    const r = meetsRequests(noSmoking, facts({ firstName: 'Pat' }))
    expect(r.ok).toBe(true)
    expect(r.unchecked).toHaveLength(3)
    expect(r.unchecked[0]).toBe("Pat hasn't said whether they smoke cigars (Sam rules it out)")
  })
  it('slow play, strict or casual rules and competitive players', () => {
    expect(meetsRequests(facts({}, { rules_out: ['slow_play'] }), facts({}, {}, { pace: 'relaxed' })).ok).toBe(false)
    expect(meetsRequests(facts({}, { rules_out: ['slow_play'] }), facts({}, {}, { pace: 'steady' })).ok).toBe(true)
    expect(meetsRequests(facts({}, { rules_out: ['strict_rules'] }), facts({}, {}, { rules: 'strict' })).ok).toBe(false)
    expect(meetsRequests(facts({}, { rules_out: ['casual_rules'] }), facts({}, {}, { rules: 'casual' })).ok).toBe(false)
    expect(meetsRequests(facts({}, { rules_out: ['competitive_players'] }), facts({}, {}, { attitude: 'competitive' })).ok).toBe(false)
  })
})

describe('the old ticked answers, read the same way', () => {
  const survey = toMatchProfile({
    industry: 'Finance', role: 'founder', meet_industries: ['Real Estate'], attitude: 'serious',
    does_cigars: true, minds_alcohol: true, pref_gender: 'female', pref_skill: 'excellent',
  })
  const f = factsFromSurvey(base(), survey, CATS, NOW)
  it('maps categories through their old values', () => {
    expect(f.own.industries).toEqual(['i-fin'])
    expect(f.own.roles).toEqual(['r-founder'])
    expect(f.wants.industries).toEqual(['i-re'])
  })
  it('maps attitude, habits and preferences', () => {
    expect(f.attitude).toBe('competitive')
    expect(f.rules).toBe('strict')
    expect(f.habits.cigars).toBe('yes')
    expect(f.rulesOut).toEqual(['alcohol'])
    expect(f.genderRequest.kind).toBe('women')
    expect(f.skillRequest).toEqual(['excellent'])
  })
  it('a written-answers member and a ticked-answers member are checked against each other', () => {
    const smokerHater = facts({ id: 'r' }, { rules_out: ['cigars'] })
    expect(mutualRequests(smokerHater, f).ok).toBe(false)
  })
})

describe('score', () => {
  const finance = (wantsRE: boolean) => facts(
    { id: wantsRE ? 'x' : 'y' },
    { own: { industries: ['i-fin'], roles: [], seniority: [] }, wants: { industries: wantsRE ? ['i-re'] : [], roles: [], seniority: [] } },
  )
  const realEstate = facts({ id: 'z' }, { own: { industries: ['i-re'], roles: [], seniority: [] }, wants: { industries: ['i-fin2'], roles: [], seniority: [] } })

  it('follows merged categories', () => {
    expect(realEstate.wants.industries).toEqual(['i-fin'])
    expect(businessFit(realEstate, finance(true))).toBe(1)
  })
  it('ranks a two-way business fit above a one-way one', () => {
    expect(pairFit(finance(true), realEstate, NOW)).toBeGreaterThan(pairFit(finance(false), realEstate, NOW))
  })
  it('stays within 0 to 100', () => {
    const s = pairFit(finance(true), realEstate, NOW)
    expect(s).toBeGreaterThanOrEqual(0)
    expect(s).toBeLessThanOrEqual(100)
  })
  it('chips are business and golf only', () => {
    const chips = fitChips(finance(true), realEstate, CATS)
    expect(chips).toContain('Wants to meet: Real Estate')
    expect(chips).toContain('Wants to meet them too')
    expect(chips.join(' ')).not.toMatch(/gender|age|smok|drink/i)
  })
})
