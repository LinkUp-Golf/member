// A member's own community (Greg, 2026-12-05): the one the app opens on. Pure,
// so it's tested.

export interface CommunityRef {
  id: string
  membership_tag: string | null
}

const norm = (s: string) => s.trim().toLowerCase()

/**
 * Their home course's community; else the community whose membership tag they
 * carry; else the first. Null only when there are no communities.
 */
export function homeCommunity(
  communities: readonly CommunityRef[],
  homeCourseCommunityId: string | null,
  tags: readonly string[],
): string | null {
  if (homeCourseCommunityId && communities.some(c => c.id === homeCourseCommunityId)) return homeCourseCommunityId
  const held = new Set(tags.map(norm))
  const byTag = communities.find(c => c.membership_tag && held.has(norm(c.membership_tag)))
  return byTag?.id ?? communities[0]?.id ?? null
}
