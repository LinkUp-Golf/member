// Which community a host hosts in (Greg, 2026-12-06). Hosts are tied to venues,
// venues to communities, and the host's GHL tag names the community:
// 'host-san diego'. A host may be placed, picked and post only at venues in a
// community their tag names. Someone with only the old 'host' tag names none,
// and is limited by their venues alone until they're converted.
//
// Server-only loader below; the rule itself is pure and tested.

import type { createAdminClient } from '@/lib/supabase-server'
import { hostCommunitySlugs } from '@/lib/ghl/tags'
import { logger } from '@/lib/logger'

type AdminClient = ReturnType<typeof createAdminClient>

/** null: no community named (the old tag), so any venue. */
export type HostCommunities = readonly string[] | null

/** Whether a venue (by its community id) is in a host's communities. */
export function venueInHostCommunities(venueCommunityId: string | null | undefined, communities: HostCommunities): boolean {
  if (communities === null) return true
  return !!venueCommunityId && communities.includes(venueCommunityId)
}

/** The community ids each host's tags name (null where they name none). */
export function communitiesFromTags(
  tags: readonly string[],
  idBySlug: ReadonlyMap<string, string>,
): HostCommunities {
  const slugs = hostCommunitySlugs([...tags])
  if (slugs.length === 0) return null
  return slugs.map(s => idBySlug.get(s)).filter((id): id is string => !!id)
}

/**
 * Each member's host communities, read from their stored GHL tags. A failed
 * read gives null (no limit beyond their venues), logged: the venues an admin
 * approved still bound them.
 */
export async function loadHostCommunities(admin: AdminClient, memberIds: readonly string[]): Promise<Map<string, HostCommunities>> {
  const out = new Map<string, HostCommunities>()
  if (memberIds.length === 0) return out
  const [members, communities] = await Promise.all([
    admin.from('members').select('id, ghl_tags').in('id', [...memberIds]),
    admin.from('communities').select('id, slug'),
  ])
  if (members.error || communities.error) {
    logger.warn('hosts: could not read host communities', {
      action: 'hosts.communities',
      errorMessage: members.error?.message ?? communities.error?.message,
    })
    memberIds.forEach(id => out.set(id, null))
    return out
  }
  const idBySlug = new Map((communities.data ?? []).map(c => [c.slug as string, c.id as string]))
  for (const m of members.data ?? []) {
    out.set(m.id as string, communitiesFromTags((m.ghl_tags as string[] | null) ?? [], idBySlug))
  }
  return out
}

/** Each venue's community id. */
export async function venueCommunities(admin: AdminClient, venueIds: readonly string[]): Promise<Map<string, string | null>> {
  if (venueIds.length === 0) return new Map()
  const { data } = await admin.from('courses').select('id, community_id').in('id', [...venueIds])
  return new Map((data ?? []).map(c => [c.id as string, (c.community_id as string | null) ?? null]))
}
