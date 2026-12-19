// Hosts restrict members from their events (Greg, 2026-12-05). Pure, so it's
// tested; the tables are host_member_restrictions and host_review_notices
// (20261206000002), loaded by ./restrictions-store.
//
// A host's exclusivity: each host decides, member by member, who shouldn't see
// the events they host — typically competitors (a wealth manager host keeping
// other wealth managers out). Matching titles automatically was considered and
// left to the host instead: titles are typed freely, and the host knows who
// they compete with.
//
//   * A restricted member doesn't see that host's events anywhere a member
//     sees the calendar (the list, the month grid, who's playing, the email
//     concierge), and can't join or claim a slot in them.
//   * They stay a member and see everything else. Nobody already signed up is
//     removed: an event they're on stays visible to them.
//   * Nobody is told. Admins see everything, and can still add anyone.
//   * A host may also exclude whole industries and jobs (2026-12-19,
//     ./exclusions), which restricts whoever matches, now or later.
//   * When a member joins, every host is asked about them (the
//     host-member-reviews cron); answering nothing leaves them unrestricted.

export interface ViewerRestrictions {
  isAdmin: boolean
  /** Hosts (member ids) who restricted this member, by name or by an exclusion they match. */
  restrictedBy: ReadonlySet<string>
  /** Events this member is on (any sign-up that isn't cancelled). */
  onEventIds: ReadonlySet<string>
}

/** Whether a member may not see this event: its host restricted them, and they aren't on it. */
export function isHiddenFrom(event: { id: string; host_member_id: string | null }, viewer: ViewerRestrictions): boolean {
  if (viewer.isAdmin || !event.host_member_id) return false
  return viewer.restrictedBy.has(event.host_member_id) && !viewer.onEventIds.has(event.id)
}

/** The events a member may see. */
export function visibleEvents<T extends { id: string; host_member_id: string | null }>(events: readonly T[], viewer: ViewerRestrictions): T[] {
  return events.filter(e => !isHiddenFrom(e, viewer))
}

// ---- The host's review list -------------------------------------------------

export interface ReviewPerson {
  id: string
  name: string
  title: string
  company: string
  industry: string
  linkedin: string
}

// Words a title shares with almost every other: they say nothing about the line of work.
const GENERIC_TITLE_WORDS = new Set([
  'and', 'of', 'the', 'for', 'at', 'in', 'a', 'an', '&', '-',
  'owner', 'founder', 'cofounder', 'co-founder', 'ceo', 'coo', 'cfo', 'cto', 'president', 'vice', 'vp', 'svp', 'evp',
  'chief', 'officer', 'executive', 'managing', 'manager', 'director', 'partner', 'principal', 'senior', 'sr', 'junior',
  'jr', 'lead', 'head', 'associate', 'assistant', 'chair', 'chairman', 'board', 'member', 'team', 'group', 'global',
  'national', 'regional', 'retired', 'self-employed', 'consultant', 'specialist', 'officer', 'llc', 'inc',
])

const words = (s: string) =>
  s.toLowerCase().split(/[^a-z0-9&-]+/).filter(w => w.length > 2 && !GENERIC_TITLE_WORDS.has(w))

/** The words in a host's own title that say what they do: suggestions for the jobs to exclude. */
export function suggestedExclusionWords(title: string): string[] {
  return [...new Set(words(title))].filter(w => w !== 'private').slice(0, 4)
}

const norm = (s: string) => s.trim().toLowerCase()

/**
 * Whether a member is likely in the host's line of work: the same industry, or
 * a title sharing a word that isn't generic ("Wealth Advisor" and "Private
 * Wealth Manager"). Only an ordering hint for the host's list; it restricts
 * nobody.
 */
export function likelyCompetitor(host: Pick<ReviewPerson, 'title' | 'industry'>, member: Pick<ReviewPerson, 'title' | 'industry'>): boolean {
  if (norm(host.industry) && norm(host.industry) === norm(member.industry)) return true
  const mine = new Set(words(host.title))
  return words(member.title).some(w => mine.has(w))
}

/** The host's list: likely competitors first, then everyone else, each by name. The host isn't on it. */
export function reviewOrder<T extends ReviewPerson>(host: ReviewPerson, members: readonly T[]): (T & { likely: boolean })[] {
  return members
    .filter(m => m.id !== host.id)
    .map(m => ({ ...m, likely: likelyCompetitor(host, m) }))
    .sort((a, b) => Number(b.likely) - Number(a.likely) || a.name.localeCompare(b.name))
}

/** The line a host is sent about a new member: name, then title and company, as far as we hold them. */
export function newMemberLine(p: Pick<ReviewPerson, 'name' | 'title' | 'company'>): string {
  const role = [p.title, p.company].map(s => s.trim()).filter(Boolean).join(', ')
  return role ? `${p.name} (${role})` : p.name
}

/** The same line for a member the host's exclusions already keep out. */
export function excludedMemberLine(line: string): string {
  return `${line}, already kept out by your exclusions`
}
