// Reads and writes host restrictions (20261206000002). Server-only (service
// role). The rules are ./restrictions (pure).

import type { createAdminClient } from '@/lib/supabase-server'
import { logger } from '@/lib/logger'
import type { ViewerRestrictions } from './restrictions'

type AdminClient = ReturnType<typeof createAdminClient>

/**
 * What decides which events a member sees. Fails open: an unreadable table
 * shows the member every event rather than an empty calendar, and is logged.
 */
export async function loadViewerRestrictions(admin: AdminClient, memberId: string, isAdmin: boolean): Promise<ViewerRestrictions> {
  if (isAdmin) return { isAdmin, restrictedBy: new Set(), onEventIds: new Set() }
  const [restricted, mine] = await Promise.all([
    admin.from('host_member_restrictions').select('host_member_id').eq('member_id', memberId),
    admin.from('event_registrations').select('event_id').eq('member_id', memberId).neq('status', 'cancelled'),
  ])
  if (restricted.error || mine.error) {
    logger.error('host restrictions: could not be read; showing every event', {
      action: 'hosts.restrictions.load',
      metadata: { member_id: memberId },
      errorMessage: restricted.error?.message ?? mine.error?.message,
    })
  }
  return {
    isAdmin,
    restrictedBy: new Set(restricted.error ? [] : (restricted.data ?? []).map(r => r.host_member_id as string)),
    onEventIds: new Set(mine.error ? [] : (mine.data ?? []).map(r => r.event_id as string)),
  }
}

/** The members a host has restricted. Throws on a failed read. */
export async function restrictedByHost(admin: AdminClient, hostMemberId: string): Promise<Set<string>> {
  const { data, error } = await admin.from('host_member_restrictions').select('member_id').eq('host_member_id', hostMemberId)
  if (error) throw new Error(error.message)
  return new Set((data ?? []).map(r => r.member_id as string))
}

/** Restricts a member from a host's events, or lifts it. */
export async function setRestricted(admin: AdminClient, hostMemberId: string, memberId: string, restricted: boolean): Promise<void> {
  const { error } = restricted
    ? await admin.from('host_member_restrictions').upsert({ host_member_id: hostMemberId, member_id: memberId }, { onConflict: 'host_member_id,member_id', ignoreDuplicates: true })
    : await admin.from('host_member_restrictions').delete().eq('host_member_id', hostMemberId).eq('member_id', memberId)
  if (error) throw new Error(error.message)
}
