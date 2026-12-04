// ============================================================
// What the member sees after saving: "Here's what we understood", and
// where the five answers start from. Pure and tested (match-reading.test.ts).
//
// The summary is the member's own reading, so it may show their own
// gender and age requests back to them. It never shows sensitive_mentions:
// those are a flag for the admin, and reading them back to a member would
// sound like an accusation.
// ============================================================

import {
  canonicalId,
  emptyAnswers,
  habitsOf,
  type Answers,
  type Category,
  type MatchReading,
} from './rules'

// ---- Where the answers start (Greg, 2026-12-03) ----------------

export interface ProfileSummaries {
  business_description?: string | null // Professional Summary
  non_golf_hobbies?: string | null     // Personal Summary
  golfer_description?: string | null   // Golfer Summary
}

/**
 * A member who hasn't written answers yet starts from their profile's three
 * summaries, so nobody writes the same thing twice; blank where the profile
 * is. LinkedIn would have come first, but LinkedIn doesn't let an app read a
 * profile (docs/decisions.md, 2026-12-03). Saved answers are never replaced.
 */
export function startingAnswers(saved: Answers | null, profile: ProfileSummaries | null): Answers {
  if (saved && Object.values(saved).some(v => v.trim())) return saved
  const a = emptyAnswers()
  const t = (v: string | null | undefined) => (typeof v === 'string' ? v.trim() : '')
  a.about_person = t(profile?.non_golf_hobbies)
  a.about_business = t(profile?.business_description)
  a.about_golfer = t(profile?.golfer_description)
  return a
}

// ---- "Here's what we understood" ----------------------------

export interface SummarySection {
  title: string
  lines: string[]
}

const PACE: Record<string, string> = { fast: 'You play fast', steady: 'You keep a steady pace', relaxed: 'You play at a relaxed pace' }
const ATTITUDE: Record<string, string> = {
  competitive: 'You play to compete',
  friendly_competition: 'You like friendly competition',
  social: 'You play for the company',
}
const RULES: Record<string, string> = {
  strict: 'You play strictly by the rules',
  by_the_book_mostly: 'You mostly play by the rules',
  casual: "You're casual about the rules",
}
const SENIORITY: Record<string, string> = {
  owner: 'owners', partner: 'partners', c_suite: 'C-suite executives', vp: 'VPs',
  director: 'directors', manager: 'managers', individual: 'individual contributors',
}

function habits(g: MatchReading['golf']): string | null {
  const parts: string[] = []
  // A reading stored before habits were asked reads as all unknown.
  const h = habitsOf(g.habits)
  const smoking = ['cigars', 'cigarettes', 'marijuana'] as const
  if (smoking.every(k => h[k] === 'no')) parts.push("you don't smoke")
  for (const k of smoking) {
    if (h[k] === 'yes') parts.push(`you smoke ${k}`)
    else if (h[k] === 'no' && !smoking.every(s => h[s] === 'no')) parts.push(`you don't smoke ${k}`)
  }
  if (h.alcohol === 'yes') parts.push('you drink on the course')
  if (h.alcohol === 'no') parts.push("you don't drink on the course")
  if (h.music === 'yes') parts.push('you like music on the course')
  if (h.music === 'no') parts.push("you'd rather not have music")
  if (!parts.length) return null
  const s = parts.join(', ')
  return s.charAt(0).toUpperCase() + s.slice(1)
}

function labels(ids: readonly string[], categories: readonly Category[]): string[] {
  const byId = new Map(categories.map(c => [c.id, c]))
  const out: string[] = []
  for (const id of ids) {
    const c = byId.get(canonicalId(id, byId) ?? '')
    if (c && !out.includes(c.label)) out.push(c.label)
  }
  return out
}

function genderLine(r: MatchReading): string | null {
  switch (r.gender_request.kind) {
    case 'men': return 'You asked to play with men'
    case 'women': return 'You asked to play with women'
    case 'same_as_me': return 'You asked to play with people of your own gender'
    default: return null
  }
}

function ageLine(r: MatchReading): string | null {
  const a = r.age_request
  if (a.kind === 'around_mine') return 'You asked to play with people around your age'
  if (a.kind !== 'range') return null
  if (a.min != null && a.max != null) return `You asked to play with people aged ${a.min} to ${a.max}`
  if (a.min != null) return `You asked to play with people aged ${a.min} or over`
  if (a.max != null) return `You asked to play with people aged ${a.max} or under`
  return null
}

const nonEmpty = (lines: (string | null | undefined)[]) => lines.filter((l): l is string => !!l && !!l.trim())

/** The reading, in plain sentences, section by section. Empty sections are left out. */
export function readingSummary(r: MatchReading, categories: readonly Category[]): SummarySection[] {
  const own = [...labels(r.own.industries, categories), ...labels(r.own.roles, categories)]
  const wants = [...labels(r.wants.industries, categories), ...labels(r.wants.roles, categories)]
  const wantsSeniority = r.wants.seniority.map(s => SENIORITY[s]).filter(Boolean)
  const g = r.golf

  const sections: SummarySection[] = [
    {
      title: 'Your business',
      lines: nonEmpty([r.business_summary, own.length ? `Filed under: ${own.join(', ')}` : null]),
    },
    {
      title: "Who you'd like to meet",
      lines: nonEmpty([
        r.wants_summary,
        wants.length ? `Introductions from: ${wants.join(', ')}` : null,
        wantsSeniority.length ? `Especially ${wantsSeniority.join(', ')}` : null,
      ]),
    },
    {
      title: 'Your golf',
      lines: nonEmpty([
        g.handicap != null ? `Handicap about ${g.handicap}` : null,
        PACE[g.pace],
        ATTITUDE[g.attitude],
        RULES[g.rules],
        habits(g),
        g.notes,
      ]),
    },
    { title: 'About you', lines: nonEmpty([r.personal]) },
    {
      title: "Who you'd rather play with",
      lines: nonEmpty([genderLine(r), ageLine(r), ...r.soft_preferences]),
    },
    { title: 'Deal-breakers', lines: r.dealbreakers },
    { title: "We weren't sure about", lines: r.uncertain },
  ]
  return sections.filter(s => s.lines.length > 0)
}
