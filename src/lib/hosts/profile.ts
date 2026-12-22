// Your Host Profile and the member page that introduces the hosts (Greg,
// 2026-12-22). Pure, so it's tested and the screens can share it; the reads
// and writes are ./profile-store.

export interface HostClub {
  club_name: string
  club_website: string
  club_town: string
}

/** What Host → Your Host Profile edits. Blank is ''. */
export interface HostProfileForm extends HostClub {
  first_name: string
  last_name: string
  role_title: string
  business_name: string
  linkedin_url: string
  message: string
}

export const HOST_CLUB_FIELDS = ['club_name', 'club_website', 'club_town'] as const

/** GHL contact custom fields holding the club, by object key. Added by hand in GHL. */
export const HOST_CLUB_FIELD_KEYS: Record<(typeof HOST_CLUB_FIELDS)[number], string> = {
  club_name: 'contact.host_club',
  club_website: 'contact.host_club_website',
  club_town: 'contact.host_club_town',
}

/**
 * Whether members see Meet Our Hosts (/meet-the-hosts). False: hosts only,
 * until enough hosts have filled in their profile (Greg, 2026-12-22, who says
 * when). This one switch decides the page (middleware), its data (GET
 * /api/hosts), its menu entry and the wording on Your Host Profile.
 */
export const MEMBERS_SEE_HOSTS: boolean = false

export const HOST_MESSAGE_MAX_LENGTH = 2000
const FIELD_MAX_LENGTH = 200

const LABELS: Record<Exclude<keyof HostProfileForm, 'message'>, string> = {
  first_name: 'First name',
  last_name: 'Last name',
  role_title: 'Title',
  business_name: 'Business name',
  linkedin_url: 'LinkedIn profile',
  club_name: 'Name of club',
  club_website: 'Club website',
  club_town: 'Location',
}

/** A web address as typed ("www.club.com") with its https://, or null when it isn't one. */
export function webAddress(raw: string | null | undefined): string | null {
  const text = (raw ?? '').trim()
  if (!text || /\s/.test(text)) return null
  try {
    const url = new URL(/^[a-z][a-z\d+.-]*:/i.test(text) ? text : `https://${text}`)
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
    if (url.username || url.password || !/\.[a-z]{2,}$/i.test(url.hostname)) return null
    return url.toString()
  } catch {
    return null
  }
}

/** A LinkedIn address, or null: GHL holds a few that aren't ("LinkedIn"). */
export function linkedinAddress(raw: string | null | undefined): string | null {
  const url = webAddress(raw)
  return url && /(^|\.)linkedin\.com$/i.test(new URL(url).hostname) ? url : null
}

/**
 * The form from a request, tidied, or what's wrong with it. A web address that
 * hasn't changed is let through as it is, so a bad one already on file never
 * stops the host saving something else.
 */
export function parseHostProfile(
  body: unknown,
  current: HostProfileForm,
): { ok: true; value: HostProfileForm } | { ok: false; error: string } {
  const b = (body ?? {}) as Record<string, unknown>
  const value = {} as HostProfileForm
  for (const field of Object.keys(LABELS) as (keyof typeof LABELS)[]) {
    const raw = b[field]
    if (typeof raw !== 'string') return { ok: false, error: `${LABELS[field]} is missing` }
    const text = raw.replace(/\s+/g, ' ').trim()
    if (text.length > FIELD_MAX_LENGTH) return { ok: false, error: `${LABELS[field]} is too long` }
    value[field] = text
  }
  if (typeof b.message !== 'string') return { ok: false, error: 'Your message is missing' }
  value.message = b.message.replace(/\r\n?/g, '\n').replace(/\n{3,}/g, '\n\n').trim()

  if (!value.first_name) return { ok: false, error: 'Type your first name' }
  if (!value.last_name) return { ok: false, error: 'Type your last name' }
  if (value.message.length > HOST_MESSAGE_MAX_LENGTH) {
    return { ok: false, error: `Keep your message under ${HOST_MESSAGE_MAX_LENGTH.toLocaleString('en-US')} characters` }
  }
  if (value.club_website && value.club_website !== current.club_website) {
    const url = webAddress(value.club_website)
    if (!url) return { ok: false, error: 'The club website doesn’t look right. It should be like www.yourclub.com' }
    value.club_website = url
  }
  if (value.linkedin_url && value.linkedin_url !== current.linkedin_url) {
    const url = linkedinAddress(value.linkedin_url)
    if (!url) return { ok: false, error: 'The LinkedIn profile doesn’t look right. It should be like linkedin.com/in/yourname' }
    value.linkedin_url = url
  }
  return { ok: true, value }
}

export interface HostVenue {
  id: string
  name: string
  city: string | null
  /** The venue's lead host, whose main club it is where they host at several. */
  lead_host_member_id?: string | null
}

type StoredClub = { [K in keyof HostClub]?: string | null }

/**
 * The club to show: what the host saved, or until they've named one, the venue
 * they host at. A saved club is never topped up from the venue, which may be a
 * different club.
 */
export function hostClub(saved: StoredClub | null | undefined, venues: readonly HostVenue[], memberId: string): HostClub {
  const own = {
    club_name: saved?.club_name?.trim() ?? '',
    club_website: saved?.club_website?.trim() ?? '',
    club_town: saved?.club_town?.trim() ?? '',
  }
  if (own.club_name) return own
  const byName = [...venues].sort((a, b) => a.name.localeCompare(b.name))
  const venue = byName.find(v => v.lead_host_member_id === memberId) ?? byName[0]
  return { ...own, club_name: venue?.name ?? '', club_town: own.club_town || (venue?.city ?? '') }
}

// ---- The member page ----------------------------------------

export interface HostIntroduction {
  id: string
  name: string
  avatar_url: string | null
  title: string
  company: string
  industry: string
  club: string
  town: string
  club_website: string | null
  linkedin: string | null
  message: string
}

export const HOST_COLUMNS = [
  { key: 'avatar_url', label: 'Picture' },
  { key: 'name', label: 'Name' },
  { key: 'title', label: 'Title' },
  { key: 'company', label: 'Company' },
  { key: 'industry', label: 'Industry' },
  { key: 'club', label: 'Club' },
  { key: 'town', label: 'Town' },
] as const

export type HostColumn = (typeof HOST_COLUMNS)[number]['key']

// "St. Mark's" finds "st marks", and accents don't matter.
const plain = (text: string) =>
  text.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[.'’]/g, '').replace(/[^a-z0-9]+/g, ' ').trim()

/** Hosts whose club and town hold every word typed, each blank box ignored. */
export function searchHosts<T extends Pick<HostIntroduction, 'club' | 'town'>>(hosts: readonly T[], search: { club: string; town: string }): T[] {
  const has = (text: string, typed: string) => {
    const held = plain(text)
    return plain(typed).split(' ').every(word => held.includes(word))
  }
  return hosts.filter(h => has(h.club, search.club) && has(h.town, search.town))
}

/** Sorted by a column: blanks last whichever way round, then by name. Picture puts hosts with one first. */
export function sortHosts<T extends HostIntroduction>(hosts: readonly T[], column: HostColumn, ascending: boolean): T[] {
  const way = ascending ? 1 : -1
  const compare = (a: string, b: string) => a.localeCompare(b, 'en', { sensitivity: 'base' })
  return [...hosts].sort((a, b) => {
    if (column === 'avatar_url') return way * (Number(!a.avatar_url) - Number(!b.avatar_url)) || compare(a.name, b.name)
    const [x, y] = [a[column], b[column]]
    if (!x !== !y) return x ? -1 : 1
    return way * compare(x, y) || compare(a.name, b.name)
  })
}
