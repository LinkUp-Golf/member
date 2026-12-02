import { describe, expect, it } from 'vitest'
import {
  buildMix,
  levelFromTitle,
  needsClassifying,
  slotStatus,
  stageFromSize,
  suggestSlots,
  type MixMember,
  type MixSlot,
} from '@/lib/insights/mix'

const settings = { decisionMakerMin: 60, startupMax: 30, enterpriseMax: 30 }

const slot = (id: string, target: number, extra: Partial<MixSlot> = {}): MixSlot => ({
  id, category: 'Owner / Exec', name: id, target, watch: 'none', sortOrder: 0, ...extra,
})
const member = (id: string, slotIds: string[], extra: Partial<MixMember> = {}): MixMember => ({
  id, slotIds, level: 'decision_maker', stage: null, ...extra,
})

describe('slotStatus', () => {
  it('a normal slot is balanced within its tolerance', () => {
    expect(slotStatus({ target: 10, watch: 'none' }, 3, 4)).toBe('balanced')
    expect(slotStatus({ target: 10, watch: 'none' }, 6, 4)).toBe('balanced')
  })

  it('a normal slot is under or over beyond it', () => {
    expect(slotStatus({ target: 20, watch: 'none' }, 2, 10)).toBe('under')
    expect(slotStatus({ target: 20, watch: 'none' }, 18, 10)).toBe('over')
  })

  it('a strict slot says stop at its target', () => {
    expect(slotStatus({ target: 5, watch: 'strict' }, 5, 50)).toBe('stop')
  })

  it('a strict slot says stop when its share runs ahead of plan, before the target', () => {
    // 3 wealth managers where the plan gives this community 1.1
    expect(slotStatus({ target: 8, watch: 'strict' }, 3, 1.1)).toBe('stop')
    expect(slotStatus({ target: 8, watch: 'strict' }, 2, 1.1)).toBe('balanced')
  })

  it('a strict slot is never flagged as under', () => {
    expect(slotStatus({ target: 8, watch: 'strict' }, 0, 6)).toBe('balanced')
  })
})

describe('buildMix', () => {
  const slots = [
    slot('tech', 10, { sortOrder: 1 }),
    slot('life', 10, { sortOrder: 2 }),
    slot('wealth', 5, { category: 'Capital Providers', watch: 'strict', sortOrder: 3 }),
  ]

  it('counts a member in every slot they fill', () => {
    const mix = buildMix(slots, [member('a', ['tech', 'life'])], settings)
    const all = mix.categories.flatMap(c => c.slots)
    expect(all.find(s => s.id === 'tech')?.actual).toBe(1)
    expect(all.find(s => s.id === 'life')?.actual).toBe(1)
    expect(mix.totals.placed).toBe(1)
  })

  it('works out expected numbers from the plan’s shares and the members placed', () => {
    const members = Array.from({ length: 5 }, (_, i) => member(`m${i}`, ['tech']))
    const tech = buildMix(slots, members, settings).categories[0]?.slots.find(s => s.id === 'tech')
    expect(tech?.expected).toBeCloseTo(2) // 10/25 of 5
  })

  it('groups slots by category in sort order, with totals', () => {
    const mix = buildMix(slots, [member('a', ['wealth'])], settings)
    expect(mix.categories.map(c => c.name)).toEqual(['Owner / Exec', 'Capital Providers'])
    expect(mix.categories[0]?.target).toBe(20)
    expect(mix.categories[1]?.actual).toBe(1)
  })

  it('recommends the slots furthest behind, never a strict one', () => {
    const members = Array.from({ length: 10 }, (_, i) => member(`m${i}`, ['tech']))
    const mix = buildMix(slots, members, settings)
    expect(mix.recruitNext.map(s => s.id)).toEqual(['life'])
  })

  it('lists members missing a slot or a level as needing classifying', () => {
    const mix = buildMix(slots, [
      member('a', ['tech']),
      member('b', []),
      member('c', ['tech'], { level: null }),
      member('d', ['gone']),
    ], settings)
    expect(mix.totals.needsClassifying).toBe(3)
    expect(mix.totals.members).toBe(4)
  })

  it('flags too few decision-makers', () => {
    const mix = buildMix(slots, [
      member('a', ['tech']),
      member('b', ['tech'], { level: 'advisor' }),
      member('c', ['tech'], { level: 'senior_leader' }),
      member('d', ['tech'], { level: null }),
    ], settings)
    expect(mix.level.known).toBe(3)
    expect(mix.level.shares.decision_maker.percent).toBe(33)
    expect(mix.level.status).toBe('low')
  })

  it('says unknown, not low, when nobody has a level yet', () => {
    expect(buildMix(slots, [member('a', [], { level: null })], settings).level.status).toBe('unknown')
  })

  it('flags too many startups or large enterprises', () => {
    const mix = buildMix(slots, [
      member('a', [], { stage: 'startup' }),
      member('b', [], { stage: 'startup' }),
      member('c', [], { stage: 'established' }),
      member('d', [], { stage: null }),
    ], settings)
    expect(mix.stage.known).toBe(3)
    expect(mix.stage.startupHeavy).toBe(true)
    expect(mix.stage.enterpriseHeavy).toBe(false)
  })
})

describe('needsClassifying', () => {
  it('ignores slots that are not the community’s', () => {
    expect(needsClassifying({ slotIds: ['x'], level: 'advisor' }, new Set(['y']))).toBe(true)
    expect(needsClassifying({ slotIds: ['y'], level: 'advisor' }, new Set(['y']))).toBe(false)
  })
})

describe('levelFromTitle', () => {
  it.each([
    ['CEO', 'decision_maker'],
    ['Co-Founder', 'decision_maker'],
    ['President & COO', 'decision_maker'],
    ['Managing Partner', 'decision_maker'],
    ['Partner', 'decision_maker'],
    ['Chief Financial Officer', 'decision_maker'],
    ['Vice President, Sales', 'advisor'],
    ['SVP, Relationship Manager', 'advisor'],
    ['Wealth Advisor', 'advisor'],
    ['Real Estate Agent', 'advisor'],
    ['Senior Account Executive', 'advisor'],
    ['Sr. Director of Operations', 'senior_leader'],
    ['Managing Director', 'senior_leader'],
    ['Head of Operations', 'senior_leader'],
    ['VP Engineering', 'senior_leader'],
    ['Product Owner', null],
    ['Counselor', null],
    ['', null],
  ])('%s → %s', (title, level) => {
    expect(levelFromTitle(title)).toBe(level)
  })
})

describe('stageFromSize', () => {
  it('reads only the sizes that say something', () => {
    expect(stageFromSize('1000_up')).toBe('enterprise')
    expect(stageFromSize('201_1000')).toBe('established')
    expect(stageFromSize('2_10')).toBeNull()
    expect(stageFromSize(null)).toBeNull()
  })
})

describe('suggestSlots', () => {
  const sd = [
    { id: 'life', name: 'Life Sciences (Biotech/Med Device)' },
    { id: 'tech', name: 'Technology / SaaS / AI' },
    { id: 'wealth', name: 'Wealth Managers' },
    { id: 'consult', name: 'Consultants' },
    { id: 'opshr', name: 'Ops / HR Consultants' },
    { id: 'soft', name: 'Software Providers' },
    { id: 'dev', name: 'Developers / Investors' },
    { id: 'mystery', name: 'Something New' },
  ]

  it('matches title, company and industry words to slots', () => {
    expect(suggestSlots({ title: 'Partner', company: 'Cedrus', industry: 'Wealth Management' }, sd)).toEqual(['wealth'])
    expect(suggestSlots({ industry: 'Biotechnology Research' }, sd)).toEqual(['life'])
  })

  it('reads a slot by the first phrase in its name', () => {
    expect(suggestSlots({ industry: 'HR Services' }, sd)).toEqual(['opshr'])
  })

  it('does not read software development as real estate development', () => {
    expect(suggestSlots({ industry: 'Software Development' }, sd)).toEqual(['soft'])
  })

  it('gives at most two, and nothing when nothing matches', () => {
    expect(suggestSlots({ industry: 'AI software consulting technology' }, sd).length).toBeLessThanOrEqual(2)
    expect(suggestSlots({ title: 'Counselor' }, sd)).toEqual([])
    expect(suggestSlots({}, sd)).toEqual([])
  })
})
