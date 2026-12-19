// Industries and lines of work a host keeps out of their events (Greg,
// 2026-12-19). Pure, so it's tested and the host's screen can preview with the
// same rule the server applies; the tables are host_exclusions and
// host_exclusion_exceptions (20261219000001), read by ./restrictions-store.
//
//   * An industry matches the member's profile industry, exactly.
//   * Job words match the member's title and company together: every word of
//     the phrase has to be there, whole, in any form ("wealth manager" finds
//     "Wealth Management" and "Private Wealth Managing Director"). Titles are
//     typed freely, so the host is shown who matches before saving.
//   * The host's own choice about a person always wins: someone they
//     restricted stays out, someone they allowed stays in.
//   * A host never excludes themselves, though they match their own rule.

import { INDUSTRY_CATEGORIES } from '@/types'

export interface HostExclusions {
  industries: string[]
  words: string[]
}

export interface ExclusionSubject {
  title: string
  company: string
  industry: string
}

export const NO_EXCLUSIONS: HostExclusions = { industries: [], words: [] }
export const MAX_EXCLUSION_WORDS = 20
export const MAX_EXCLUSION_WORD_LENGTH = 40

/** The industries a host can tick. "Other" says nothing about who someone is. */
export const EXCLUDABLE_INDUSTRIES: string[] = INDUSTRY_CATEGORIES.filter(c => c !== 'Other')

const SUFFIXES = ['ments', 'ment', 'ings', 'ing', 'ants', 'ant', 'ers', 'ors', 'ory', 'er', 'or', 's']

// The part of a word its forms share: manager, managing and management are one
// word here, as are advisor, adviser and advisory. At least four letters stay.
function stem(word: string): string {
  let w = word
  for (;;) {
    const suffix = SUFFIXES.find(s => w.endsWith(s) && w.length - s.length >= 4)
    if (!suffix) break
    w = w.slice(0, -suffix.length)
  }
  return w.length > 4 && w.endsWith('e') ? w.slice(0, -1) : w
}

const stems = (text: string): string[] =>
  text
    .toLowerCase()
    .replace(/[.'’]/g, '') // C.P.A. is CPA
    .split(/[^\p{L}\p{N}]+/u)
    .filter(w => w && w !== 'and' && w !== 'of' && w !== 'the')
    .map(stem)

const sameText = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase()

/** What keeps this member out of the host's events: the industry or words matched, or null. */
export function exclusionReason(exclusions: HostExclusions, member: ExclusionSubject): string | null {
  if (member.industry.trim()) {
    const industry = exclusions.industries.find(i => sameText(i, member.industry))
    if (industry) return industry
  }
  if (exclusions.words.length === 0) return null
  const held = new Set(stems(`${member.title} ${member.company}`))
  if (held.size === 0) return null
  return exclusions.words.find(phrase => {
    const wanted = stems(phrase)
    return wanted.length > 0 && wanted.every(w => held.has(w))
  }) ?? null
}

export type HostChoice = 'restricted' | 'allowed' | null

/** Whether a member is kept out, the host's own choice about them coming first. */
export function isKeptOut(choice: HostChoice, reason: string | null): boolean {
  if (choice) return choice === 'restricted'
  return reason !== null
}

/** Hosts whose exclusions keep this member out. Never the member's own. */
export function hostsExcluding(
  memberId: string,
  member: ExclusionSubject,
  rules: readonly (HostExclusions & { host_member_id: string })[],
  allowedBy: ReadonlySet<string>,
): string[] {
  return rules
    .filter(r => r.host_member_id !== memberId && !allowedBy.has(r.host_member_id) && exclusionReason(r, member) !== null)
    .map(r => r.host_member_id)
}

/** Job words as typed, tidied: one space between words, no commas. '' when there's nothing to match on. */
export function tidyExclusionWord(raw: string): string {
  const text = raw.replace(/[,;]/g, ' ').replace(/\s+/g, ' ').trim()
  return stems(text).some(w => w.length >= 2) ? text : ''
}

/** A host's exclusions from a request, or what's wrong with them. */
export function parseExclusions(body: unknown): { ok: true; value: HostExclusions } | { ok: false; error: string } {
  const b = (body ?? {}) as { industries?: unknown; words?: unknown }
  const texts = (v: unknown): v is string[] => Array.isArray(v) && v.every(x => typeof x === 'string')
  if (!texts(b.industries) || !texts(b.words)) return { ok: false, error: 'Could not read your choices' }
  if (b.industries.some(i => !EXCLUDABLE_INDUSTRIES.includes(i))) return { ok: false, error: 'Pick industries from the list' }
  const words: string[] = []
  for (const raw of b.words) {
    const word = tidyExclusionWord(raw)
    if (!word) return { ok: false, error: 'Type a job, such as wealth manager' }
    if (word.length > MAX_EXCLUSION_WORD_LENGTH) return { ok: false, error: `Keep each job under ${MAX_EXCLUSION_WORD_LENGTH} letters` }
    if (!words.some(w => sameText(w, word))) words.push(word)
  }
  if (words.length > MAX_EXCLUSION_WORDS) return { ok: false, error: `You can list up to ${MAX_EXCLUSION_WORDS} jobs` }
  return { ok: true, value: { industries: [...new Set(b.industries)], words } }
}
