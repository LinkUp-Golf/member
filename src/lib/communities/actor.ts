// Loads what src/lib/communities/permissions.ts needs to know about a member:
// which venues they're an approved host at. Server-only (service-role client),
// called behind withAuth.
//
// Fails closed: a read that errors gives the member no Host rights rather than
// guessing. Admin rights come from members.is_admin, already checked by
// withAuth, so an admin is never locked out by this.

import type { createAdminClient } from '@/lib/supabase-server'
import type { Actor } from './permissions'
import { logger } from '@/lib/logger'
import { loadHostCommunities, venueCommunities, venueInHostCommunities } from '@/lib/hosts/community'

type AdminClient = ReturnType<typeof createAdminClient>

export async function loadActor(admin: AdminClient, memberId: string, isAdmin: boolean): Promise<Actor> {
  const hosted = await admin
    .from('host_venues')
    .select('course_id, hosts!inner(member_id, status)')
    .eq('hosts.member_id', memberId)
    // A suspended host (no host tag in GHL) keeps their venues and loses the rights.
    .eq('hosts.status', 'active')
    .eq('status', 'approved')

  if (hosted.error) {
    logger.error('communities: failed to load roles', {
      action: 'communities.load_actor',
      metadata: { member_id: memberId },
      errorMessage: hosted.error.message,
    })
  }

  const approved = hosted.error ? [] : (hosted.data ?? []).map(r => r.course_id as string)
  // Only venues in a community their host tag names (host-san diego).
  const [communities, venues] = await Promise.all([
    loadHostCommunities(admin, [memberId]),
    venueCommunities(admin, approved),
  ])
  const mine = communities.get(memberId) ?? null

  return {
    memberId,
    isAdmin,
    hostVenueIds: approved.filter(id => venueInHostCommunities(venues.get(id), mine)),
  }
}
