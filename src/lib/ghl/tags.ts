// ============================================================
// GHL Tag constants — single source of truth.
// Every tag reference across the codebase imports from here.
// Adding a new course/location only requires adding a row here.
// ============================================================

// ---- Guest tag ----------------------------------------------
// Someone a member brought onto a round who wasn't in GHL at all — added by
// name and email at booking time, then provisioned a contact and a member row
// so they can be booked, sign in and answer their invitation.
//
// It's the only tag such a guest is given. It used to ride alongside every
// access tag, which made a guest indistinguishable from a paying member: it
// fired GHL's membership workflow ('avi member - active'), stamped a membership
// start date, and counted toward referral commission. Now it grants course
// access on its own — it's in COURSE_TAG_MAP below — and is deliberately NOT in
// MEMBERSHIP_TAGS, so a guest can play and use the app without ever being
// treated as someone who bought a membership.
export const MEMBER_GUEST_TAG = 'member-guest'

// ---- Active member tags per course --------------------------
// Keys are GHL contact tags; values are Supabase course slugs.
//
// 'member-active-SD' follows the community-scoped scheme we're moving to:
// <what>-<state>-<COMMUNITY>, where SD is San Diego. A second community lands
// as 'member-active-LA' pointing at its own slug, instead of needing another
// course-specific prefix like 'avi'. The 'avi …' spellings predate the scheme
// and stay live — this is purely additive, so nobody loses access.
export const COURSE_TAG_MAP = {
  'avi member':          'aviara',
  'avi member - active': 'aviara', // id to trigger ghl workflow
  'member-active-SD':    'aviara',
  // Access only, never a membership — see MEMBER_GUEST_TAG above. Points at the
  // one community there is; a second would need guests mapped to theirs.
  [MEMBER_GUEST_TAG]:    'aviara',
  // A partner league's free month (BabesGolf, Greg 2026-12-07): full access as
  // a San Diego member for 30 days. See PARTNER_TRIAL_TAGS below.
  'trial-babesgolf':     'aviara',
} as const satisfies Record<string, string>

export type CourseTag = keyof typeof COURSE_TAG_MAP

// ---- Community membership tags --------------------------------
// A community's membership tag where the home course isn't fixed by the tag
// (Greg, 2026-12-06): Orange County and Riverside, which have no venues yet.
// The home course is the community's first active venue (by name), and none
// until it has one; they're members either way. Value: communities.slug.
// San Diego's 'member-active-SD' stays in COURSE_TAG_MAP, pointing at Aviara.
export const COMMUNITY_MEMBER_TAGS: Record<string, string> = {
  'member-active-oc':        'orange-county',
  'member-active-riverside': 'riverside',
}
export type CourseSlug = (typeof COURSE_TAG_MAP)[CourseTag]

// ---- Partner trial tags ---------------------------------------
// A free month for a partner league's members (BabesGolf first; Greg,
// 2026-12-07; src/lib/partners/trial.ts). The tag gives full access, as a
// member has, not a guest's. It is not a membership: it's not in
// MEMBERSHIP_TAGS, so it starts no GHL membership workflow and earns no
// referral commission. The daily cron takes it off when the month ends.
// Value: the partner's key (partner_trials.partner).
export const PARTNER_TRIAL_TAGS: Record<string, string> = {
  'trial-babesgolf': 'babesgolf',
}
/**
 * Left on the contact for good when someone signs up through a partner, so GHL
 * can tell later where they came from. Grants nothing.
 */
export const PARTNER_SOURCE_TAGS: Record<string, string> = {
  babesgolf: 'source-babesgolf',
}

// ---- Derived helpers ----------------------------------------

/** All tags that grant any course access */
export const ALL_ACCESS_TAGS = Object.keys(COURSE_TAG_MAP) as CourseTag[]

/** Unique course slugs across all access tags — use this instead of hardcoding a slug. */
export const COURSE_SLUGS = [...new Set(Object.values(COURSE_TAG_MAP))] as CourseSlug[]

// ---- Role tags ----------------------------------------------
// GHL tags that make someone a referral partner / host. These grant app access
// on their own — a person carrying one can log in and use their workspace even
// without a golf membership (they become a 'non_member' member row with no home
// course). Someone can hold both a membership tag and a role tag.
export const PARTNER_ROLE_TAG = 'referral-partner'

// A host's tag names the community they host in (Greg, 2026-12-06): 'host-' and
// the community's name, lower case, e.g. 'host-san diego'. A new community's
// host tag is a new row here, as its membership tag is in COURSE_TAG_MAP and
// COMMUNITY_BY_TAG. Value: the community's slug (communities.slug).
export const HOST_COMMUNITY_TAGS: Record<string, string> = {
  'host-san diego': 'san-diego',
  'host-oc':        'orange-county',
  'host-riverside': 'riverside',
}
/**
 * The tag before 2026-12-06, which named no community. Still read while
 * production converts to host-<community> (a host tagged only this way may be
 * placed at any venue); remove it here once no contact carries it.
 */
export const LEGACY_HOST_TAG = 'host'
export const HOST_ROLE_TAGS: string[] = [...Object.keys(HOST_COMMUNITY_TAGS), LEGACY_HOST_TAG]

// A revoked host's last days as a member (Greg, 2026-12-20): someone whose
// membership came only from hosting keeps member access for a short while, so
// they can join (src/lib/hosts/assessment.ts). Counts as membership of the
// community, like the host tag it replaces, but makes nobody a host and isn't
// in MEMBERSHIP_TAGS. The daily cron takes it off. Value: the community's slug.
export const HOST_GRACE_TAGS: Record<string, string> = {
  'host-grace-san diego': 'san-diego',
  'host-grace-oc':        'orange-county',
  'host-grace-riverside': 'riverside',
}
export const ROLE_ACCESS_TAGS: string[] = [PARTNER_ROLE_TAG, ...HOST_ROLE_TAGS]

/** Every tag that lets someone into the app — course/membership tags plus roles. */
export const ALL_LOGIN_TAGS = [...ALL_ACCESS_TAGS, ...Object.keys(COMMUNITY_MEMBER_TAGS), ...Object.keys(HOST_GRACE_TAGS), ...ROLE_ACCESS_TAGS] as string[]

// ---- Case-insensitive matching ------------------------------
// Tag checks compare normalised forms, never raw strings. GHL applies its own
// case rules to a tag name, an admin can retype one by hand when granting
// access, and 'member-active-SD' is the first tag we carry that isn't already
// lowercase — so an exact match would leave course access, and the login gate
// behind it, depending on capitalisation nobody controls.
//
// Only the comparison is normalised. The map keys keep GHL's own spelling
// because that's what gets written back onto a contact.

const norm = (tag: string) => tag.trim().toLowerCase()

const COURSE_SLUG_BY_NORM: ReadonlyMap<string, CourseSlug> = new Map(
  Object.entries(COURSE_TAG_MAP).map(([tag, slug]) => [norm(tag), slug])
)

/** Case-insensitive "is `tag` in this list". */
function holds(tags: string[], tag: string): boolean {
  const target = norm(tag)
  return tags.some(t => norm(t) === target)
}

/** Case-insensitive "do these two tag lists share anything". */
export function tagsOverlap(a: string[], b: string[]): boolean {
  const first = new Set(a.map(norm))
  return b.some(tag => first.has(norm(tag)))
}

/**
 * Returns true if a tag grants access to any course.
 *
 * Not a `tag is CourseTag` guard any more: 'AVI MEMBER' passes this check but
 * isn't literally one of the map's keys, so narrowing to CourseTag would be a
 * lie the compiler believes.
 */
export function isAccessTag(tag: string): boolean {
  return COURSE_SLUG_BY_NORM.has(norm(tag))
}

/** Returns the course slug for a given access tag, or null */
export function courseSlugForTag(tag: string): CourseSlug | null {
  return COURSE_SLUG_BY_NORM.get(norm(tag)) ?? null
}

/**
 * The course access tags this list holds, in COURSE_TAG_MAP order, spelled the
 * canonical way regardless of how they arrived. The first entry is the one the
 * sync treats as the member's home course.
 */
export function courseTagsHeld(tags: string[]): CourseTag[] {
  return ALL_ACCESS_TAGS.filter(tag => holds(tags, tag))
}

/** Whether the person carries the referral-partner role tag. */
export function hasPartnerTag(tags: string[]): boolean {
  return holds(tags, PARTNER_ROLE_TAG)
}

/** Whether the person carries a host tag (any community's, or the old 'host'). */
export function hasHostTag(tags: string[]): boolean {
  return HOST_ROLE_TAGS.some(tag => holds(tags, tag))
}

/**
 * The communities (slugs) a host's tags name, sorted. Empty for someone with
 * only the old 'host' tag, or none.
 */
export function hostCommunitySlugs(tags: string[]): string[] {
  const held = new Set(tags.map(norm))
  return [...new Set(
    Object.entries(HOST_COMMUNITY_TAGS).filter(([tag]) => held.has(norm(tag))).map(([, slug]) => slug),
  )].sort()
}

/** The communities (slugs) a revoked host still has member access to, sorted. */
export function hostGraceSlugs(tags: string[]): string[] {
  const held = new Set(tags.map(norm))
  return [...new Set(
    Object.entries(HOST_GRACE_TAGS).filter(([tag]) => held.has(norm(tag))).map(([, slug]) => slug),
  )].sort()
}

/**
 * Whether two tag lists disagree on a role (host or referral partner). withAuth
 * re-syncs the member when they do, so a role tag given in GHL to someone
 * already signed in reaches the app at their next request.
 */
export function roleTagsChanged(stored: string[], live: string[]): boolean {
  return hasHostTag(stored) !== hasHostTag(live)
    || hostCommunitySlugs(stored).join() !== hostCommunitySlugs(live).join()
    || hasPartnerTag(stored) !== hasPartnerTag(live)
}

/** Whether the person came in as a member's guest rather than as a member. */
export function hasMemberGuestTag(tags: string[]): boolean {
  return holds(tags, MEMBER_GUEST_TAG)
}

/** The partner whose free month these tags hold, or null. */
export function partnerTrialOf(tags: string[]): string | null {
  const held = new Set(tags.map(norm))
  const hit = Object.entries(PARTNER_TRIAL_TAGS).find(([tag]) => held.has(norm(tag)))
  return hit ? hit[1] : null
}

/** Whether the person is on a partner's free month. */
export function hasTrialTag(tags: string[]): boolean {
  return partnerTrialOf(tags) !== null
}

/**
 * Returns true if a tag array grants course access or a role — a course access
 * tag OR a role tag (referral partner / host).
 *
 * No longer the login gate: anyone with a GHL contact may sign in, and a
 * contact without a membership is a guest (isGuestOnly). This now decides
 * whose GHL contacts the bulk sync imports, and whether a guest being added to
 * a round needs the member-guest tag to have course access.
 */
export function hasAnyAccessTag(tags: string[]): boolean {
  return hasCourseAccessTag(tags) || ROLE_ACCESS_TAGS.some(tag => holds(tags, tag))
}

/**
 * Whether the person is a golf member: a course access tag, a community
 * membership tag, or a host's community tag (a host is a member of their
 * community). False for a referral partner or old-'host'-only user.
 */
export function hasCourseAccessTag(tags: string[]): boolean {
  return ALL_ACCESS_TAGS.some(tag => holds(tags, tag)) || communityMemberSlugs(tags).length > 0
}

/**
 * The communities (slugs) someone is a member of by a community tag, with no
 * course fixed by the tag: a community membership tag (member-active-oc), in
 * map order, then a host's community tag (host-san diego), then a revoked
 * host's grace tag (host-grace-san diego).
 *
 * A host is a member of their community (Greg, 2026-12-12): free membership is
 * how hosts are paid, so the host tag alone gives them a home course, a place
 * in the directory and Curated Introductions. It is still not a membership tag
 * (MEMBERSHIP_TAGS): no GHL membership workflow, no membership dates, no
 * referral commission. The old 'host' tag names no community and so counts
 * for nothing here.
 */
export function communityMemberSlugs(tags: string[]): string[] {
  const members = Object.entries(COMMUNITY_MEMBER_TAGS).filter(([tag]) => holds(tags, tag)).map(([, slug]) => slug)
  return [...new Set([...members, ...hostCommunitySlugs(tags), ...hostGraceSlugs(tags)])]
}

/** Whether hosting (or having just hosted: HOST_GRACE_TAGS) makes them a member of some community. */
export function hasHostMembership(tags: string[]): boolean {
  return hostCommunitySlugs(tags).length > 0 || hostGraceSlugs(tags).length > 0
}

// ---- Membership tags ----------------------------------------
// The tags that mean "this person holds a membership" — the signal referral
// commission is paid on. Narrower than ALL_ACCESS_TAGS on purpose: an access
// tag like 'member-guest' grants course access without being a membership.
// 'member-active-SD' belongs here, not just in COURSE_TAG_MAP: it means an
// active member, so a referral that converts into one has to earn commission
// the same as 'avi member - active' does. `satisfies` keeps this list honest —
// a tag named here that isn't a real course tag won't compile.
export const MEMBERSHIP_TAGS: readonly string[] = [
  'avi member',
  'avi member - active',
  'member-active-SD',
  ...Object.keys(COMMUNITY_MEMBER_TAGS),
]

/**
 * San Diego's old membership tags. GHL's "Golf Membership" workflow still adds
 * and removes 'avi member - active' as a subscription changes status. They let
 * someone into the app but not the directory, which needs 'member-active-SD'.
 */
const OLD_MEMBERSHIP_TAGS = ['avi member', 'avi member - active']

export function withoutOldMembershipTags(tags: string[]): string[] {
  return tags.filter(t => !holds(OLD_MEMBERSHIP_TAGS, t))
}

/** Returns true if a tag array marks the person as a member. */
export function hasMembershipTag(tags: string[]): boolean {
  return MEMBERSHIP_TAGS.some(tag => holds(tags, tag))
}

/**
 * Whether someone is in the app as a guest: let in by an access tag (a member's
 * guest) but holding no membership, and no host or partner
 * role either. A guest gets their own bookings and their own account and
 * nothing else — the API by withAuth (`allowGuests`), the pages by the
 * middleware redirect (@/lib/auth/guest-paths). Admins are exempt at both;
 * that's a property of the member row, not of the tags, so callers check it.
 */
export function isGuestOnly(tags: string[]): boolean {
  return !hasMembershipTag(tags) && !hasTrialTag(tags) && !hasPartnerTag(tags) && !hasHostTag(tags)
    && hostGraceSlugs(tags).length === 0
}
