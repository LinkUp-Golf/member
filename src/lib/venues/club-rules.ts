// A venue's club rules (Greg, 2026-12-14): private clubs differ — no phones in
// some areas, no hats in the clubhouse, no golf shoes in the parking lot — and
// the host who plays there knows them. Typed as free text by the venue's hosts
// (Host → My Venues) or an admin (Admin → Courses), and shown to members on
// the calendar before they join. Pure, so it's tested.
//
// Stored in courses.booking_rules, the venue's existing free-text "rules"
// column (20260625000001), so whatever an admin already wrote there carries
// over and no migration is needed.

/** The most a venue's rules may run to. A page of rules, not a handbook. */
export const CLUB_RULES_MAX_LENGTH = 2000

export const CLUB_RULES_TOO_LONG_MESSAGE =
  `Club rules can be at most ${CLUB_RULES_MAX_LENGTH.toLocaleString('en-US')} characters.`

export type ClubRulesParse =
  | { ok: true; value: string | null }
  | { ok: false; error: string }

/**
 * What to store for a venue's rules. Blank (or only whitespace) clears them;
 * line breaks are kept, since a rule a line is how people write them; Windows
 * line endings are normalised and runs of blank lines collapsed to one.
 */
export function parseClubRules(input: unknown): ClubRulesParse {
  if (input === null || input === undefined) return { ok: true, value: null }
  if (typeof input !== 'string') return { ok: false, error: 'Club rules must be text.' }
  const text = input
    .replace(/\r\n?/g, '\n')
    .split('\n')
    .map(line => line.trimEnd())
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim()
  if (!text) return { ok: true, value: null }
  if (text.length > CLUB_RULES_MAX_LENGTH) return { ok: false, error: CLUB_RULES_TOO_LONG_MESSAGE }
  return { ok: true, value: text }
}

/**
 * The rules as lines to show, one per rule. A leading bullet, dash or number
 * a host typed is taken off, since the screen draws its own; blank lines go.
 */
export function clubRulesLines(text: string | null | undefined): string[] {
  if (!text) return []
  return text
    .split(/\r?\n/)
    .map(line => line.trim().replace(/^(?:[-*•–]|\d+[.)])\s+/, '').trim())
    .filter(Boolean)
}
