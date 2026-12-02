// Community Mix — how a community's members compare with the mix planned for
// it, the first widget of the business dashboard (/insights). Pure: no I/O.
//
// Greg, 2026-12-02. Targets are guidance, not quotas: what matters is that the
// mix is balanced and no slot is massively over or under. Reality may move
// them (more CFOs than expected is welcome). Three things are watched:
//   - strict slots (real estate agents, wealth managers, life insurance
//     agents): abundant, easy to recruit, and too many spoils events for
//     everyone, so they say "Stop recruiting" at their target, or sooner when
//     their share of the community runs ahead of plan;
//   - decision-makers (owners, founders, C-suite, investors) should dominate:
//     at least `decisionMakerMin` percent;
//   - company stage: not too many startups, not too many large-enterprise
//     executives (a softer concern, so amber, never red).
//
// Balance is judged on shares, not counts: early on every slot is short of its
// count, and what matters at an event is the proportion. A slot's expected
// number is its share of the plan applied to the members classified so far.

export type Level = 'decision_maker' | 'senior_leader' | 'advisor'
export type Stage = 'startup' | 'established' | 'enterprise'
export type Watch = 'none' | 'strict'

export const LEVELS: readonly { value: Level; label: string; hint: string }[] = [
  { value: 'decision_maker', label: 'Decision-maker',  hint: 'Owner, founder, C-suite or investor' },
  { value: 'senior_leader',  label: 'Senior leader',   hint: 'Director, VP or head of a function' },
  { value: 'advisor',        label: 'Advisor / agent', hint: 'Sells a service to businesses or people' },
]

export const STAGES: readonly { value: Stage; label: string }[] = [
  { value: 'startup',     label: 'Startup' },
  { value: 'established', label: 'Established business' },
  { value: 'enterprise',  label: 'Large enterprise' },
]

export const isLevel = (v: unknown): v is Level => LEVELS.some(l => l.value === v)
export const isStage = (v: unknown): v is Stage => STAGES.some(s => s.value === v)

export interface MixSlot {
  id: string
  category: string
  name: string
  target: number
  watch: Watch
  sortOrder: number
}

export interface MixMember {
  id: string
  slotIds: readonly string[]
  level: Level | null
  stage: Stage | null
}

export interface MixSettings {
  /** Percent of members (with a level) who should be decision-makers, at least. */
  decisionMakerMin: number
  /** Percent of members (with a stage) at startups, at most. */
  startupMax: number
  /** Percent of members (with a stage) at large enterprises, at most. */
  enterpriseMax: number
}

/**
 * under: recruit here. balanced: fine. over: heavier than planned (amber).
 * stop: a strict slot at its target or ahead of its share (red).
 */
export type SlotStatus = 'under' | 'balanced' | 'over' | 'stop'

export interface SlotResult extends MixSlot {
  actual: number
  /** What the plan's share would give the members classified so far. */
  expected: number
  status: SlotStatus
}

export interface CategoryResult {
  name: string
  target: number
  actual: number
  slots: SlotResult[]
}

export interface Share { count: number; percent: number }

export interface Mix {
  totals: {
    /** Members in the community. */
    members: number
    /** Members placed in at least one slot. */
    placed: number
    /** Members missing a slot or a level: the "Needs classifying" list. */
    needsClassifying: number
    target: number
  }
  categories: CategoryResult[]
  /** The slots furthest behind their share, strict slots excluded. */
  recruitNext: SlotResult[]
  level: {
    known: number
    shares: Record<Level, Share>
    min: number
    status: 'ok' | 'low' | 'unknown'
  }
  stage: {
    known: number
    shares: Record<Stage, Share>
    startupMax: number
    enterpriseMax: number
    startupHeavy: boolean
    enterpriseHeavy: boolean
  }
}

export const RECRUIT_NEXT_COUNT = 5

/** How far a normal slot may drift from its expected number before it's flagged. */
export function tolerance(expected: number): number {
  return Math.max(2, expected * 0.5)
}

export function slotStatus(slot: Pick<MixSlot, 'target' | 'watch'>, actual: number, expected: number): SlotStatus {
  if (slot.watch === 'strict') {
    if ((slot.target > 0 && actual >= slot.target) || actual > expected + 1) return 'stop'
    return 'balanced'
  }
  const t = tolerance(expected)
  if (actual > expected + t) return 'over'
  if (actual < expected - t) return 'under'
  return 'balanced'
}

export function needsClassifying(m: Pick<MixMember, 'slotIds' | 'level'>, slotIds: ReadonlySet<string>): boolean {
  return !m.level || !m.slotIds.some(id => slotIds.has(id))
}

const pct = (count: number, of: number) => (of > 0 ? Math.round((count / of) * 100) : 0)

export function buildMix(slots: readonly MixSlot[], members: readonly MixMember[], settings: MixSettings): Mix {
  const slotIds = new Set(slots.map(s => s.id))
  const targetTotal = slots.reduce((n, s) => n + s.target, 0)
  const placed = members.filter(m => m.slotIds.some(id => slotIds.has(id))).length

  const actualBySlot = new Map<string, number>()
  for (const m of members) {
    for (const id of new Set(m.slotIds)) {
      if (slotIds.has(id)) actualBySlot.set(id, (actualBySlot.get(id) ?? 0) + 1)
    }
  }

  const results: SlotResult[] = [...slots]
    .sort((a, b) => a.sortOrder - b.sortOrder || a.name.localeCompare(b.name))
    .map(s => {
      const actual = actualBySlot.get(s.id) ?? 0
      const expected = targetTotal > 0 ? (s.target / targetTotal) * placed : 0
      return { ...s, actual, expected, status: slotStatus(s, actual, expected) }
    })

  const categories: CategoryResult[] = []
  for (const r of results) {
    let c = categories.find(x => x.name === r.category)
    if (!c) { c = { name: r.category, target: 0, actual: 0, slots: [] }; categories.push(c) }
    c.target += r.target
    c.actual += r.actual
    c.slots.push(r)
  }

  const recruitNext = results
    .filter(r => r.watch !== 'strict' && r.target > r.actual && r.expected - r.actual > 0.5)
    .sort((a, b) => (b.expected - b.actual) - (a.expected - a.actual) || b.target - a.target)
    .slice(0, RECRUIT_NEXT_COUNT)

  const withLevel = members.filter(m => m.level)
  const levelShares = Object.fromEntries(LEVELS.map(({ value }) => {
    const count = withLevel.filter(m => m.level === value).length
    return [value, { count, percent: pct(count, withLevel.length) }]
  })) as Record<Level, Share>

  const withStage = members.filter(m => m.stage)
  const stageShares = Object.fromEntries(STAGES.map(({ value }) => {
    const count = withStage.filter(m => m.stage === value).length
    return [value, { count, percent: pct(count, withStage.length) }]
  })) as Record<Stage, Share>

  return {
    totals: {
      members: members.length,
      placed,
      needsClassifying: members.filter(m => needsClassifying(m, slotIds)).length,
      target: targetTotal,
    },
    categories,
    recruitNext,
    level: {
      known: withLevel.length,
      shares: levelShares,
      min: settings.decisionMakerMin,
      status: withLevel.length === 0
        ? 'unknown'
        : levelShares.decision_maker.percent < settings.decisionMakerMin ? 'low' : 'ok',
    },
    stage: {
      known: withStage.length,
      shares: stageShares,
      startupMax: settings.startupMax,
      enterpriseMax: settings.enterpriseMax,
      startupHeavy: withStage.length > 0 && stageShares.startup.percent > settings.startupMax,
      enterpriseHeavy: withStage.length > 0 && stageShares.enterprise.percent > settings.enterpriseMax,
    },
  }
}

// ---- Suggestions for the admin who classifies a member -----------------------
// Only suggestions: nothing is counted until an admin confirms it.

const words = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, ' ')} `
const hasAny = (text: string, terms: readonly string[]) => terms.some(t => text.includes(` ${t} `))

/** A member's level read from their job title, or null when it can't be told. */
export function levelFromTitle(title: string | null | undefined): Level | null {
  if (!title?.trim()) return null
  const t = words(title)
  const vice = hasAny(t, ['vice', 'vp', 'svp', 'evp', 'avp'])
  if (
    hasAny(t, ['founder', 'cofounder', 'co founder', 'ceo', 'cfo', 'coo', 'cto', 'cmo', 'cro', 'cio', 'ciso',
      'chief', 'owner', 'proprietor', 'managing partner', 'general partner', 'principal', 'investor', 'chairman', 'chair'])
    || (hasAny(t, ['president']) && !vice)
    || (hasAny(t, ['partner']) && !hasAny(t, ['partner manager', 'partnerships']))
  ) {
    if (!hasAny(t, ['product owner'])) return 'decision_maker'
  }
  if (hasAny(t, ['agent', 'advisor', 'adviser', 'broker', 'realtor', 'relationship manager', 'account executive',
    'account executives', 'financial planner', 'loan officer', 'sales', 'producer', 'representative', 'associate'])) {
    return 'advisor'
  }
  if (vice || hasAny(t, ['director', 'head', 'managing director', 'manager', 'lead', 'senior'])) return 'senior_leader'
  return null
}

/** Company stage from the survey's company size: only the sizes that say it. */
export function stageFromSize(size: string | null | undefined): Stage | null {
  if (size === '1000_up') return 'enterprise'
  if (size === '51_200' || size === '201_1000') return 'established'
  return null
}

/**
 * Words that point at a slot, keyed by a phrase in the slot's name. Slots are
 * per community and named by the admin, so a slot whose name matches none of
 * these simply gets no suggestion.
 */
const SLOT_HINTS: readonly { slot: string; terms: readonly string[] }[] = [
  { slot: 'life sciences', terms: ['biotech', 'biotechnology', 'pharma', 'pharmaceutical', 'pharmaceuticals', 'life sciences', 'medical device', 'med device', 'diagnostics', 'bioscience', 'biologics', 'healthcare life sciences'] },
  { slot: 'technology saas', terms: ['saas', 'ai', 'technology', 'tech'] },
  { slot: 'aerospace', terms: ['aerospace', 'defense', 'defence'] },
  { slot: 'consumer', terms: ['consumer', 'ecommerce', 'e commerce', 'retail', 'skincare', 'apparel'] },
  { slot: 'manufacturing', terms: ['manufacturing', 'industrial', 'energy'] },
  { slot: 'business services', terms: ['business services', 'coaching'] },
  { slot: 'hospitality', terms: ['hospitality', 'golf', 'leisure', 'restaurant', 'hotel'] },
  { slot: 'attorneys', terms: ['attorney', 'lawyer', 'law', 'legal', 'professional services legal'] },
  { slot: 'cpas', terms: ['cpa', 'accountant', 'accounting', 'tax', 'professional services accounting'] },
  { slot: 'fractional', terms: ['fractional'] },
  { slot: 'recruiters', terms: ['recruiter', 'recruiting', 'recruitment', 'staffing', 'hr recruitment'] },
  { slot: 'consultants', terms: ['consultant', 'consulting', 'professional services consulting'] },
  { slot: 'marketing', terms: ['marketing agency', 'advertising', 'agency', 'creative', 'digital media'] },
  { slot: 'life insurance', terms: ['life insurance'] },
  { slot: 'commercial insurance', terms: ['commercial insurance', 'benefits', 'property casualty'] },
  { slot: 'commercial bankers', terms: ['bank', 'banker', 'banking'] },
  { slot: 'wealth', terms: ['wealth', 'wealth management', 'financial advisor', 'wealth advisor', 'financial planner'] },
  { slot: 'private equity', terms: ['private equity', 'search fund', 'financial sponsor'] },
  { slot: 'venture', terms: ['venture', 'vc'] },
  { slot: 'private lenders', terms: ['private lender', 'private lending', 'private credit'] },
  { slot: 'commercial brokers', terms: ['commercial real estate', 'commerical real estate', 'cre'] },
  { slot: 'residential', terms: ['residential real estate', 'realtor', 'real estate agent', 'real estate advisor'] },
  { slot: 'developers', terms: ['real estate developer', 'real estate development', 'real estate investor', 'estates'] },
  { slot: 'construction', terms: ['construction', 'general contractor', 'contractor', 'builder'] },
  { slot: 're lenders', terms: ['mortgage', 'mortgage fund', 'residential financing'] },
  { slot: 'it msp', terms: ['it services', 'msp', 'managed services', 'it solutions'] },
  { slot: 'cyber', terms: ['cybersecurity', 'cyber', 'infosec', 'security'] },
  { slot: 'software providers', terms: ['software', 'software development', 'business software'] },
  { slot: 'ops hr', terms: ['hr services', 'human resources', 'peo', 'operations consulting'] },
  { slot: 'data ai', terms: ['data', 'analytics', 'machine learning'] },
  { slot: 'community leaders', terms: ['chamber', 'association'] },
  { slot: 'media', terms: ['media', 'podcast', 'publisher'] },
  { slot: 'nonprofit', terms: ['non profit', 'nonprofit', 'foundation', 'charity'] },
  { slot: 'super connectors', terms: ['connector', 'connections', 'networking'] },
]

export const MAX_SUGGESTED_SLOTS = 2

/**
 * The slots a member's title, company and industry point at, best first, at
 * most two. Empty when nothing matches.
 */
export function suggestSlots(
  member: { title?: string | null; company?: string | null; industry?: string | null },
  slots: readonly Pick<MixSlot, 'id' | 'name'>[],
): string[] {
  const text = words([member.title, member.company, member.industry].filter(Boolean).join(' '))
  if (!text.trim()) return []
  const scored: { id: string; score: number }[] = []
  for (const s of slots) {
    const name = words(s.name)
    // The phrase that comes first in the name wins: "Ops / HR Consultants" is
    // ops hr, not consultants.
    const at = (h: { slot: string }) => name.indexOf(` ${h.slot} `)
    const hint = SLOT_HINTS
      .filter(h => at(h) >= 0)
      .sort((a, b) => at(a) - at(b) || b.slot.length - a.slot.length)[0]
    if (!hint) continue
    const score = hint.terms.filter(t => text.includes(` ${t} `)).length
    if (score > 0) scored.push({ id: s.id, score })
  }
  return scored.sort((a, b) => b.score - a.score).slice(0, MAX_SUGGESTED_SLOTS).map(s => s.id)
}
