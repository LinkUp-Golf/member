// ============================================================
// Curated Introductions, Phase 3 piece 3: who fits whom, from the AI's
// reading of written answers. Pure: no I/O, `now` passed in, tested in
// src/__tests__/match-fit.test.ts.
//
// Until every member has written answers (Phase 5), a member may have a
// reading, the old ticked answers, or both. Each is turned into the same
// shape (MatchFacts) so one set of rules decides any pair. A pair where
// neither has a reading is still decided by the old rules (../rules.ts),
// unchanged; candidates.ts chooses.
//
// Requests are filters, checked both ways, as before: gender and age
// (Greg, 2026-12-03, against the other member's private gender and date of
// birth), the habits and golf a member rules out, and the old survey's
// skill and attitude preferences. What a request needs but the other member
// hasn't said doesn't rule them out: it's listed for the admin ("unchecked")
// until Phase 4 asks the question. Wording the AI couldn't place ("unclear")
// is listed too ("flags"). Everyone left is scored out of 100, mostly on
// whether each is who the other wants to meet in business.
//
// Nothing here puts a request, a gender, an age or a habit into a chip:
// chips are business and golf only, as in ../rules.ts.
// ============================================================

import type { MatchProfile } from '../survey'
import { skillFromHandicap } from '../rules'
import {
  HABIT_KINDS,
  canonicalId,
  categoryKey,
  habitsOf,
  type AgeRequest,
  type Category,
  type GenderRequest,
  type HabitKind,
  type MatchReading,
  type RuleOut,
  type Seniority,
  type YesNo,
} from './rules'

type Pace = MatchReading['golf']['pace']
type Attitude = MatchReading['golf']['attitude']
type GolfRules = MatchReading['golf']['rules']
type Skill = 'excellent' | 'good' | 'new'

export interface Side { industries: string[]; roles: string[]; seniority: Seniority[] }

/** One member as these rules see them, whichever answers they gave. */
export interface MatchFacts {
  id: string
  firstName: string
  source: 'reading' | 'survey'
  gender: 'male' | 'female' | 'prefer_not' | null
  age: number | null
  handicap: number | null
  skill: Skill | null
  own: Side
  wants: Side
  pace: Pace
  attitude: Attitude
  rules: GolfRules
  habits: Record<HabitKind, YesNo>
  rulesOut: RuleOut[]
  genderRequest: { kind: GenderRequest; quote: string }
  ageRequest: { kind: AgeRequest; min: number | null; max: number | null; quote: string }
  /** The old survey's preferences; a reading leaves them null. */
  skillRequest: Skill[] | null
  attitudeRequest: Attitude | null
  interests: string
  nonprofits: string[]
  lastSignIn: string | null
}

/** What every member has, whichever answers they gave. */
export interface BaseFacts {
  id: string
  firstName: string
  gender: string | null
  dateOfBirth: string | null
  handicap: number | null
  hobbies: string | null
  nonprofits: string[]
  lastSignIn: string | null
}

/** "Around my age" means within this many years either way. Default; docs/decisions.md. */
export const AROUND_MY_AGE_YEARS = 10

export function ageOn(dateOfBirth: string | null, now: Date): number | null {
  const m = dateOfBirth && /^(\d{4})-(\d{2})-(\d{2})/.exec(dateOfBirth)
  if (!m) return null
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  let age = now.getUTCFullYear() - y
  if (now.getUTCMonth() + 1 < mo || (now.getUTCMonth() + 1 === mo && now.getUTCDate() < d)) age--
  return age >= 0 && age < 120 ? age : null
}

const gender = (g: string | null): MatchFacts['gender'] =>
  g === 'male' || g === 'female' || g === 'prefer_not' ? g : null

function ids(list: readonly string[], categories: readonly Category[]): string[] {
  const byId = new Map(categories.map(c => [c.id, c]))
  return [...new Set(list.map(id => canonicalId(id, byId)).filter((id): id is string => !!id))]
}

function base(b: BaseFacts, now: Date) {
  return {
    id: b.id,
    firstName: b.firstName,
    gender: gender(b.gender),
    age: ageOn(b.dateOfBirth, now),
    handicap: b.handicap,
    nonprofits: b.nonprofits,
    lastSignIn: b.lastSignIn,
  }
}

// ---- From a reading -----------------------------------------

export function factsFromReading(b: BaseFacts, r: MatchReading, categories: readonly Category[], now: Date): MatchFacts {
  const handicap = r.golf?.handicap ?? b.handicap
  return {
    ...base(b, now),
    source: 'reading',
    handicap,
    skill: handicap != null ? skillFromHandicap(handicap) : null,
    own: { industries: ids(r.own?.industries ?? [], categories), roles: ids(r.own?.roles ?? [], categories), seniority: r.own?.seniority ?? [] },
    wants: { industries: ids(r.wants?.industries ?? [], categories), roles: ids(r.wants?.roles ?? [], categories), seniority: r.wants?.seniority ?? [] },
    pace: r.golf?.pace ?? 'unknown',
    attitude: r.golf?.attitude ?? 'unknown',
    rules: r.golf?.rules ?? 'unknown',
    habits: habitsOf(r.golf?.habits),
    rulesOut: r.rules_out ?? [],
    genderRequest: r.gender_request ?? { kind: 'none', quote: '' },
    ageRequest: r.age_request ?? { kind: 'none', min: null, max: null, quote: '' },
    skillRequest: null,
    attitudeRequest: null,
    interests: [r.personal, b.hobbies].filter(Boolean).join(' '),
  }
}

// ---- From the old ticked answers ----------------------------

const SURVEY_ATTITUDE: Record<string, Attitude> = { serious: 'competitive', friendly: 'friendly_competition', relaxed: 'social' }
const SURVEY_RULES: Record<string, GolfRules> = { serious: 'strict', relaxed: 'casual' }
const SURVEY_SKILLS: Record<string, Skill[]> = { excellent: ['excellent'], good: ['excellent', 'good'], new: ['new'] }

/** A stored checkbox value (an industry label, a role value), or a named industry, as category ids. */
function legacyIds(values: readonly (string | null)[], kind: Category['kind'], categories: readonly Category[]): string[] {
  const out: string[] = []
  for (const v of values) {
    if (!v) continue
    const c = categories.find(x => x.kind === kind && (x.legacy_value === v || x.key === categoryKey(v)))
    if (c) out.push(c.id)
  }
  return ids(out, categories)
}

export function factsFromSurvey(b: BaseFacts, m: MatchProfile, categories: readonly Category[], now: Date): MatchFacts {
  const yn = (v: boolean | null): YesNo => (v === true ? 'yes' : v === false ? 'no' : 'unknown')
  return {
    ...base(b, now),
    source: 'survey',
    skill: m.skill ?? (b.handicap != null ? skillFromHandicap(b.handicap) : null),
    own: {
      industries: legacyIds([m.industry, m.industry_other], 'industry', categories),
      roles: legacyIds([m.role], 'role', categories),
      seniority: m.role === 'founder' ? ['owner'] : [],
    },
    wants: {
      industries: legacyIds([...m.meet_industries, m.meet_industry_other], 'industry', categories),
      roles: legacyIds(m.meet_roles, 'role', categories),
      seniority: [],
    },
    pace: 'unknown',
    attitude: (m.attitude && SURVEY_ATTITUDE[m.attitude]) || 'unknown',
    rules: (m.attitude && SURVEY_RULES[m.attitude]) || 'unknown',
    habits: Object.fromEntries(HABIT_KINDS.map(h => [h, yn(m[`does_${h}`])])) as Record<HabitKind, YesNo>,
    rulesOut: HABIT_KINDS.filter(h => m[`minds_${h}`] === true),
    genderRequest: {
      kind: m.pref_gender === 'male' ? 'men' : m.pref_gender === 'female' ? 'women' : 'none',
      quote: '',
    },
    ageRequest: { kind: 'none', min: null, max: null, quote: '' },
    skillRequest: m.pref_skill && m.pref_skill !== 'any' ? SURVEY_SKILLS[m.pref_skill] ?? null : null,
    attitudeRequest: m.pref_attitude && m.pref_attitude !== 'any' ? SURVEY_ATTITUDE[m.pref_attitude] ?? null : null,
    interests: b.hobbies ?? '',
  }
}

// ---- Requests (filters) -------------------------------------

const HABIT_WORDS: Record<HabitKind, string> = {
  cigars: 'smoke cigars', cigarettes: 'smoke cigarettes', marijuana: 'smoke marijuana',
  alcohol: 'drink on the course', music: 'play music on the course',
}

export interface RequestCheck {
  ok: boolean
  /** What a request needs that the other member hasn't said. Doesn't rule them out. */
  unchecked: string[]
  /** Wording that might be a request the AI couldn't place. */
  flags: string[]
}

/** Whether `other` meets what `seeker` asked for. One direction. */
export function meetsRequests(seeker: MatchFacts, other: MatchFacts): RequestCheck {
  const unchecked: string[] = []
  const flags: string[] = []
  const no = { ok: false, unchecked, flags }
  const quote = (q: string) => (q ? `: "${q}"` : '')

  switch (seeker.genderRequest.kind) {
    case 'men': if (other.gender !== 'male') return no; break
    case 'women': if (other.gender !== 'female') return no; break
    case 'same_as_me':
      if (seeker.gender !== 'male' && seeker.gender !== 'female') return no
      if (other.gender !== seeker.gender) return no
      break
    case 'unclear': flags.push(`${seeker.firstName} may have a gender request${quote(seeker.genderRequest.quote)}`); break
  }

  const ar = seeker.ageRequest
  if (ar.kind === 'around_mine') {
    if (seeker.age == null || other.age == null) return no
    if (Math.abs(seeker.age - other.age) > AROUND_MY_AGE_YEARS) return no
  } else if (ar.kind === 'range') {
    if (other.age == null) return no
    if (ar.min != null && other.age < ar.min) return no
    if (ar.max != null && other.age > ar.max) return no
  } else if (ar.kind === 'unclear') {
    flags.push(`${seeker.firstName} may have an age request${quote(ar.quote)}`)
  }

  const hasnt = (what: string) => unchecked.push(`${other.firstName} hasn't said whether they ${what} (${seeker.firstName} rules it out)`)
  for (const r of seeker.rulesOut) {
    if ((HABIT_KINDS as readonly string[]).includes(r)) {
      const v = other.habits[r as HabitKind]
      if (v === 'yes') return no
      if (v === 'unknown') hasnt(HABIT_WORDS[r as HabitKind])
    } else if (r === 'slow_play') {
      if (other.pace === 'relaxed') return no
      if (other.pace === 'unknown') hasnt('play at a good pace')
    } else if (r === 'strict_rules') {
      if (other.rules === 'strict') return no
      if (other.rules === 'unknown') hasnt('play strictly by the rules')
    } else if (r === 'casual_rules') {
      if (other.rules === 'casual') return no
      if (other.rules === 'unknown') hasnt('play casually about the rules')
    } else if (r === 'competitive_players') {
      if (other.attitude === 'competitive') return no
      if (other.attitude === 'unknown') hasnt('play to compete')
    }
  }

  if (seeker.skillRequest) {
    if (!other.skill) unchecked.push(`${other.firstName}'s golf level isn't known (${seeker.firstName} asked for a level)`)
    else if (!seeker.skillRequest.includes(other.skill)) return no
  }
  if (seeker.attitudeRequest) {
    if (other.attitude === 'unknown') unchecked.push(`${other.firstName}'s golf attitude isn't known (${seeker.firstName} asked for one)`)
    else if (other.attitude !== seeker.attitudeRequest) return no
  }
  return { ok: true, unchecked, flags }
}

/** Both directions. */
export function mutualRequests(a: MatchFacts, b: MatchFacts): RequestCheck {
  const ab = meetsRequests(a, b)
  const ba = meetsRequests(b, a)
  return { ok: ab.ok && ba.ok, unchecked: [...ab.unchecked, ...ba.unchecked], flags: [...ab.flags, ...ba.flags] }
}

// ---- Score ----------------------------------------------------

/** Out of 100, on the same scale as the old rules so both kinds of pair sort together. */
export const FIT_WEIGHTS = { business: 45, golf: 35, interests: 10, active: 10 } as const

const overlaps = (a: readonly string[], b: readonly string[]) => a.some(x => b.includes(x))

/** How well B is who A wants to meet, 0 to 1. No stated wish counts as half. */
export function businessFit(a: MatchFacts, b: MatchFacts): number {
  const parts: number[] = []
  if (a.wants.industries.length) parts.push(overlaps(a.wants.industries, b.own.industries) ? 1 : 0)
  if (a.wants.roles.length) parts.push(overlaps(a.wants.roles, b.own.roles) ? 1 : 0)
  if (a.wants.seniority.length && b.own.seniority.length) parts.push(overlaps(a.wants.seniority, b.own.seniority) ? 1 : 0)
  return parts.length ? parts.reduce((s, p) => s + p, 0) / parts.length : 0.5
}

const PACE_ORDER: Partial<Record<Pace, number>> = { fast: 0, steady: 1, relaxed: 2 }
const ATTITUDE_ORDER: Partial<Record<Attitude, number>> = { competitive: 0, friendly_competition: 1, social: 2 }

function closeness(x: number | undefined, y: number | undefined): number {
  if (x == null || y == null) return 0.5
  return [1, 0.5, 0][Math.abs(x - y)] ?? 0
}

/** How well their golf goes together, 0 to 1. Anything unknown counts as half. */
export function golfFit(a: MatchFacts, b: MatchFacts): number {
  const pace = closeness(PACE_ORDER[a.pace], PACE_ORDER[b.pace])
  const attitude = closeness(ATTITUDE_ORDER[a.attitude], ATTITUDE_ORDER[b.attitude])
  let level = 0.5
  if (a.handicap != null && b.handicap != null) {
    const d = Math.abs(a.handicap - b.handicap)
    level = d <= 6 ? 1 : d <= 12 ? 0.5 : 0
  }
  return (pace + attitude + level) / 3
}

const WORD_STOP = new Set(['with', 'that', 'this', 'from', 'your', 'have', 'they', 'their', 'into', 'more', 'about', 'also', 'like', 'some', 'them', 'well', 'good', 'great', 'enjoy', 'love', 'loves', 'family', 'friends', 'time'])
const wordSet = (t: string) => new Set(t.toLowerCase().split(/[^a-z0-9]+/).filter(w => w.length >= 4 && !WORD_STOP.has(w)))

function interestsFit(a: MatchFacts, b: MatchFacts): number {
  const causes = new Set(b.nonprofits.map(n => n.trim().toLowerCase()))
  if (a.nonprofits.some(n => causes.has(n.trim().toLowerCase()))) return 1
  const theirs = wordSet(b.interests)
  for (const w of wordSet(a.interests)) if (theirs.has(w)) return 0.5
  return 0
}

function activeFit(b: MatchFacts, now: Date): number {
  if (!b.lastSignIn) return 0
  const days = (now.getTime() - new Date(b.lastSignIn).getTime()) / 86_400_000
  return days <= 14 ? 1 : days <= 30 ? 0.5 : 0
}

export function directionalFit(a: MatchFacts, b: MatchFacts, now: Date): number {
  return FIT_WEIGHTS.business * businessFit(a, b)
    + FIT_WEIGHTS.golf * golfFit(a, b)
    + FIT_WEIGHTS.interests * interestsFit(a, b)
    + FIT_WEIGHTS.active * activeFit(b, now)
}

/** Geometric mean of both directions: a match has to work for both. */
export function pairFit(a: MatchFacts, b: MatchFacts, now: Date): number {
  return Math.round(Math.sqrt(directionalFit(a, b, now) * directionalFit(b, a, now)))
}

// ---- Chips ----------------------------------------------------

/** The reasons, for the admin: business and golf only. About B, from A's side. */
export function fitChips(a: MatchFacts, b: MatchFacts, categories: readonly Category[]): string[] {
  const label = (id: string) => categories.find(c => c.id === id)?.label
  const chips: string[] = []
  const ind = a.wants.industries.filter(i => b.own.industries.includes(i)).map(label).filter(Boolean)
  const roles = a.wants.roles.filter(r => b.own.roles.includes(r)).map(label).filter(Boolean)
  if (ind.length) chips.push(`Wants to meet: ${ind.join(', ')}`)
  if (roles.length) chips.push(`Wants to meet: ${roles.join(', ')}`)
  const back = b.wants.industries.some(i => a.own.industries.includes(i)) || b.wants.roles.some(r => a.own.roles.includes(r))
  if (back) chips.push('Wants to meet them too')
  if (a.handicap != null && b.handicap != null && Math.abs(a.handicap - b.handicap) <= 6) chips.push('Similar handicap')
  if (a.pace !== 'unknown' && a.pace === b.pace) chips.push('Same pace')
  if (a.attitude !== 'unknown' && a.attitude === b.attitude) chips.push('Same attitude to the game')
  return chips
}
