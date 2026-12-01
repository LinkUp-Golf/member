// Which GHL users staff a venue's calendar when an admin sets the venue up.
//
// Becoming a host used to create the member a GHL user, and a GHL calendar and
// schedule for their venue. The community calendar uses none of them, so nothing
// here creates anything any more (Greg, 2026-11-30); hosts who already have a
// GHL user keep it.

import type { SupabaseClient } from '@supabase/supabase-js'

/**
 * The GHL users of every host granted this venue — who a calendar created for
 * it should be staffed by.
 *
 * Usually one. A venue two hosts share gets both, first one primary, which is
 * what GHL's own round-robin expects.
 */
export async function hostUserIdsForCourse(
  admin: SupabaseClient,
  courseId: string,
): Promise<string[]> {
  const { data } = await admin
    .from('host_venues')
    .select('host:hosts(ghl_user_id, status)')
    .eq('course_id', courseId)

  const ids: string[] = []
  for (const row of data ?? []) {
    const host = Array.isArray(row.host) ? row.host[0] : row.host
    const typed = host as { ghl_user_id?: string | null; status?: string } | null
    if (typed?.status !== 'active') continue
    const id = typed.ghl_user_id?.trim()
    if (id && !ids.includes(id)) ids.push(id)
  }
  return ids
}
