// Reading a member's partner trial. Server-only.

import type { createAdminClient } from '@/lib/supabase-server'
import { hasMembershipTag, hasTrialTag } from '@/lib/ghl/tags'
import { logger } from '@/lib/logger'

type AdminClient = ReturnType<typeof createAdminClient>

/**
 * The day a member's free month ends (expires_on, the first day without
 * access), or null when nothing limits them: an admin, a member, anyone not on
 * a trial. Unreadable is null too: the tag comes off at the end either way,
 * so failing open costs at most an event joined past the month.
 */
export async function trialExpiryFor(admin: AdminClient, memberId: string, isAdmin: boolean): Promise<string | null> {
  if (isAdmin) return null
  const { data: member } = await admin.from('members').select('ghl_contact_id, ghl_tags').eq('id', memberId).maybeSingle()
  const tags = (member?.ghl_tags as string[] | null) ?? []
  if (!member?.ghl_contact_id || hasMembershipTag(tags) || !hasTrialTag(tags)) return null
  const { data, error } = await admin
    .from('partner_trials')
    .select('expires_on')
    .eq('ghl_contact_id', member.ghl_contact_id)
    .eq('status', 'active')
    .order('expires_on', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) {
    logger.warn('Trial unreadable; not limiting the event date', { action: 'partner_trial.expiry', errorMessage: error.message })
    return null
  }
  return (data?.expires_on as string | undefined) ?? null
}
