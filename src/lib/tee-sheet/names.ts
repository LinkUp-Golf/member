// Names on the club's tee sheet: reading them, and telling whether two are the
// same person, might be, or aren't. Pure, so it's tested.
//
// The club's sheet takes "Last, First"; names typed by hand there also come
// "First Last". A name that only might be the same (Will / William, a typo) is
// never acted on: it's shown to Greg instead.

import { titleCaseName } from '@/lib/utils'

export interface PersonName {
  first: string
  last: string
}

const SUFFIXES = new Set(['jr', 'sr', 'ii', 'iii', 'iv'])

function plain(s: string): string {
  return s
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]/gu, '')
    .replace(/\s+/g, ' ')
    .trim()
}

function words(s: string): string[] {
  return plain(s).split(' ').filter(w => w && !SUFFIXES.has(w))
}

/** Reads "Last, First" or "First Last", ignoring case, accents, middle initials and Jr. */
export function readName(text: string): PersonName | null {
  const comma = text.indexOf(',')
  let first: string[]
  let last: string[]
  if (comma >= 0) {
    last = words(text.slice(0, comma))
    first = words(text.slice(comma + 1))
  } else {
    const all = words(text)
    last = all.slice(-1)
    first = all.slice(0, -1)
  }
  if (first.length > 1) first = first.filter((w, i) => i === 0 || w.length > 1)
  if (!first.length || !last.length) return null
  return { first: first.join(' '), last: last.join(' ') }
}

export function sameName(a: PersonName, b: PersonName): boolean {
  return a.first === b.first && a.last === b.last
}

const NICKNAMES: readonly (readonly string[])[] = [
  ['william', 'will', 'bill', 'billy', 'willy'],
  ['robert', 'rob', 'bob', 'bobby', 'robbie'],
  ['richard', 'rich', 'rick', 'dick', 'ricky'],
  ['james', 'jim', 'jimmy', 'jamie'],
  ['john', 'jack', 'johnny', 'jon'],
  ['michael', 'mike', 'mick', 'mikey'],
  ['thomas', 'tom', 'tommy'],
  ['charles', 'charlie', 'chuck', 'chas'],
  ['edward', 'ed', 'eddie', 'ted', 'ned'],
  ['anthony', 'tony'],
  ['henry', 'hank', 'harry'],
  ['lawrence', 'laurence', 'larry'],
  ['gerald', 'jerry', 'gerry', 'jerome'],
  ['elizabeth', 'liz', 'beth', 'betty', 'eliza', 'lisa'],
  ['katherine', 'catherine', 'kathryn', 'kate', 'kathy', 'cathy', 'katie'],
  ['margaret', 'maggie', 'meg', 'peggy'],
  ['patricia', 'patrick', 'pat', 'patty', 'trish'],
  ['jacqueline', 'jackie'],
  ['susan', 'sue', 'suzanne', 'susie'],
  ['deborah', 'debra', 'deb', 'debbie'],
  ['theodore', 'ted', 'theo'],
  ['stephen', 'steven', 'steve'],
  ['jeffrey', 'geoffrey', 'jeff', 'geoff'],
  ['gregory', 'greg'],
  ['joseph', 'joe', 'joey'],
  ['andrew', 'andy', 'drew'],
  ['alexander', 'alexandra', 'alex', 'sandy'],
]

function distance(a: string, b: string): number {
  let row = Array.from({ length: b.length + 1 }, (_, i) => i)
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) {
      next.push(Math.min((row[j] ?? 0) + 1, (next[j - 1] ?? 0) + 1, (row[j - 1] ?? 0) + (a[i - 1] === b[j - 1] ? 0 : 1)))
    }
    row = next
  }
  return row[b.length] ?? 0
}

/** Not the same, but close enough that they may be one person. */
export function mightBeSame(a: PersonName, b: PersonName): boolean {
  if (sameName(a, b)) return false
  // "Francis Gaetani" and "Gaetani": middle names end up in either half.
  const lastWord = (n: PersonName) => n.last.split(' ').at(-1)
  if (a.last === b.last || lastWord(a) === lastWord(b)) {
    if (a.first.startsWith(b.first) || b.first.startsWith(a.first)) return true
    if (NICKNAMES.some(g => g.includes(a.first) && g.includes(b.first))) return true
    if (distance(a.first, b.first) <= 2 && Math.max(a.first.length, b.first.length) > 3) return true
  }
  if (a.first === b.first && distance(a.last, b.last) <= 2) return true
  if (a.first === b.last && a.last === b.first) return true
  return distance(`${a.first} ${a.last}`, `${b.first} ${b.last}`) <= 2
}

/** "Cisneros, Felix" for a member; null without both names (never an email). */
export function memberSheetName(first?: string | null, last?: string | null): string | null {
  const f = titleCaseName((first ?? '').trim())
  const l = titleCaseName((last ?? '').trim())
  return f && l ? tidy(`${l}, ${f}`) : null
}

/**
 * "Lee, Sam" for a guest named in the app. Null for one whose details aren't
 * known yet ("Guest", "TBD", a first name alone): the club holds those as a
 * placeholder until the name is confirmed.
 */
export function guestSheetName(text: string): string | null {
  const clean = titleCaseName(text.trim())
  if (/^(guest|tbd|tba|tbc|friend|unknown|player|plus one)\b/i.test(clean)) return null
  if (!readName(clean)) return null
  if (clean.includes(',')) return tidy(clean)
  const at = clean.lastIndexOf(' ')
  return tidy(`${clean.slice(at + 1)}, ${clean.slice(0, at)}`)
}

/** Only what a name is made of, and short enough for the club's box. */
function tidy(name: string): string | null {
  return name.length <= 50 && /^[\p{L}\p{M}'’. -]+, [\p{L}\p{M}'’. -]+$/u.test(name) ? name : null
}
