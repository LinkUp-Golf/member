// What Admin → Communities may save about a community. Pure, so it's tested.

export interface CommunityInput {
  name?: string
  slug?: string
  membership_tag?: string | null
  timezone?: string
  active?: boolean
}

const TIMEZONE_RE = /^[A-Za-z]+(?:\/[A-Za-z0-9_+-]+)+$/

export const communitySlug = (name: string) =>
  name.trim().toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '')

/**
 * The columns to write, from what the screen sent. A new community needs a
 * name (its slug follows from it); the membership tag is the GHL tag that puts
 * a member in it, e.g. 'member-active-SD'.
 */
export function communityInput(body: Record<string, unknown>, creating: boolean): { ok: true; value: CommunityInput } | { ok: false; error: string } {
  const value: CommunityInput = {}
  if ('name' in body || creating) {
    const name = typeof body.name === 'string' ? body.name.trim() : ''
    if (name.length < 2 || name.length > 60) return { ok: false, error: 'Give the community a name (2 to 60 characters).' }
    value.name = name
    if (creating) value.slug = communitySlug(name)
  }
  if ('membership_tag' in body) {
    const tag = typeof body.membership_tag === 'string' ? body.membership_tag.trim() : ''
    if (tag.length > 60) return { ok: false, error: 'That tag is too long.' }
    value.membership_tag = tag || null
  }
  if ('timezone' in body) {
    const tz = typeof body.timezone === 'string' ? body.timezone.trim() : ''
    if (!TIMEZONE_RE.test(tz)) return { ok: false, error: 'Pick a timezone such as America/Los_Angeles.' }
    value.timezone = tz
  }
  if ('active' in body) {
    if (typeof body.active !== 'boolean') return { ok: false, error: 'Active is on or off.' }
    value.active = body.active
  }
  if (!creating && Object.keys(value).length === 0) return { ok: false, error: 'Nothing to change' }
  return { ok: true, value }
}
