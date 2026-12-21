// Who the member directory lists. Pure, so it's tested.
//
// A member with no name at all (their GHL contact has none) is left out: they
// sorted to the top of the alphabetical list as a blank row (Greg,
// 2026-11-29). They're still members everywhere else, and a name added in GHL
// brings them back at the next sync.
//
// The directory lists only people carrying their community's membership tag
// (`communities.membership_tag`, 'member-active-SD' for San Diego), Greg
// 2026-12-03. Before that it listed every 'active' row at the course, and an
// old access tag such as 'nbd client' or 'avi member - active' keeps a row
// 'active' — so taking 'member-active-SD' off someone in GHL left them in the
// directory. Only the listing changed: what the old tags let someone do in the
// app (sign in, book as a guest) is unchanged.
//
// A host of the community (host-san diego) is listed too: a host is a member
// of their community (Greg, 2026-12-12; communityMemberSlugs in @/lib/ghl/tags).

import { hasMembershipTag, hasTrialTag, hostCommunitySlugs, hostGraceSlugs, partnerTrialOf } from '@/lib/ghl/tags'
import { partnerName } from '@/lib/partners/trial'

/** Whether a member row has any name to list them by. */
export function hasName(m: { first_name?: string | null; last_name?: string | null }): boolean {
  return `${m.first_name ?? ''}${m.last_name ?? ''}`.trim() !== ''
}

const norm = (tag: string) => tag.trim().toLowerCase()

/**
 * Whether the member carries the community's membership tag, or hosts in it
 * (`communitySlug`: its host-<community> tag). With no tag set for the
 * community, any membership tag counts (never an access-only one like
 * 'nbd client' or 'member-guest': those are guests, not members).
 */
export function holdsCommunityMembership(
  m: { ghl_tags?: string[] | null },
  communityTag: string | null | undefined,
  communitySlug?: string | null,
): boolean {
  const tags = m.ghl_tags ?? []
  if (communitySlug && [...hostCommunitySlugs(tags), ...hostGraceSlugs(tags)].includes(communitySlug)) return true
  const wanted = communityTag?.trim() ? norm(communityTag) : null
  return wanted ? tags.some(t => norm(t) === wanted) : hasMembershipTag(tags)
}

/**
 * Whether the directory lists this member. Someone on a partner's free month
 * (BabesGolf) is listed too, with the partner's label beside their name
 * (`trialLabel`): Greg, 2026-12-07. Their trial tag points at the home course,
 * so they're only in their own community's list.
 */
export function listedInDirectory(
  m: { first_name?: string | null; last_name?: string | null; ghl_tags?: string[] | null },
  communityTag: string | null | undefined,
  communitySlug?: string | null,
): boolean {
  return hasName(m) && (holdsCommunityMembership(m, communityTag, communitySlug) || hasTrialTag(m.ghl_tags ?? []))
}

/**
 * The label shown beside a member on a partner's free month ('BabesGolf'), or
 * null for everyone else. A member who has since joined shows none.
 */
export function trialLabel(m: { ghl_tags?: string[] | null }): string | null {
  const tags = m.ghl_tags ?? []
  if (hasMembershipTag(tags)) return null
  const partner = partnerTrialOf(tags)
  return partner ? partnerName(partner) : null
}
