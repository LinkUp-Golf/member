// Who the member directory lists. Pure, so it's tested.
//
// A member with no name at all (their GHL contact has none) is left out: they
// sorted to the top of the alphabetical list as a blank row (Greg,
// 2026-11-29). They're still members everywhere else, and a name added in GHL
// brings them back at the next sync.

/** Whether a member row has any name to list them by. */
export function hasName(m: { first_name?: string | null; last_name?: string | null }): boolean {
  return `${m.first_name ?? ''}${m.last_name ?? ''}`.trim() !== ''
}
