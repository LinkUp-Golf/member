// A venue's short name (Greg, 2026-12-20): what the calendar's month squares
// print, where "Park Hyatt Aviara Golf Club" is cut off and "Aviara" isn't.
// Worked out from the venue's name by dropping the words every club has, and
// replaced by courses.short_name where an admin typed one (Admin → Courses).
// Everywhere with room still prints the full name. Pure, so it's tested.

export const SHORT_NAME_MAX_LENGTH = 24

export const SHORT_NAME_TOO_LONG_MESSAGE =
  `The short name can be at most ${SHORT_NAME_MAX_LENGTH} characters.`

/** Hotel brands in front of the name golfers use. */
const BRAND = /^(?:park hyatt|grand hyatt|fairmont|omni)\s+(?=\S)/i

/** Dropped wherever they appear. Longest first, so no half is left behind. */
const CLUB_WORDS =
  /\b(?:(?:golf|country)\s*(?:&|and)\s*(?:golf|country)\s+club|country\s+club|golf\s+(?:club|course|links|resort|center|centre)|resort)\b(?:\s*(?:&|and)\s*spa\b)?/gi

/** Left at the front or back once those are gone. */
const LEADING = /^(?:(?:the|of|at)\s+|[\s,&–-]+)/i
const TRAILING = /(?:\s+(?:the|of|at|and|club|golf|gc|cc)|[\s,&–-]+)$/i

function stripAll(text: string, pattern: RegExp): string {
  let out = text
  while (pattern.test(out)) out = out.replace(pattern, '')
  return out
}

/** The short name worked out from a venue's full name. */
export function autoShortName(name: string): string {
  const full = name.replace(/\s+/g, ' ').trim()
  let short = full.replace(CLUB_WORDS, ' ').replace(/\s+/g, ' ').trim()
  short = stripAll(short, LEADING).replace(BRAND, '')
  short = stripAll(short, TRAILING)
  // A name made only of those words ("The Golf Club") keeps them.
  return /[a-z0-9]/i.test(short) && !/^(?:the|of|at|and|club|golf)$/i.test(short) ? short : full
}

/** What to print: the admin's short name, else the automatic one. */
export function shortVenueName(name: string, saved?: string | null): string {
  return saved?.trim() || autoShortName(name)
}

export type ShortNameParse =
  | { ok: true; value: string | null }
  | { ok: false; error: string }

/** What to store. Blank goes back to the automatic name. */
export function parseShortName(input: unknown): ShortNameParse {
  if (input === null || input === undefined) return { ok: true, value: null }
  if (typeof input !== 'string') return { ok: false, error: 'The short name must be text.' }
  const text = input.replace(/\s+/g, ' ').trim()
  if (text.length > SHORT_NAME_MAX_LENGTH) return { ok: false, error: SHORT_NAME_TOO_LONG_MESSAGE }
  return { ok: true, value: text || null }
}
