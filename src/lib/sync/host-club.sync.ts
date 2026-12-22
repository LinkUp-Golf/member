// GHL → app for a host's club (Host Club, Host Club Website, Host Club Town),
// by the profile sync's rule: GHL wins where it says something, and a blank
// there never clears what the host wrote. The other way is pushProfileToGhl.
// Best-effort: a failure here never breaks a sign-in or a sync.

import { getContactCustomFieldValues } from '@/lib/ghl/client'
import { HOST_CLUB_FIELD_KEYS, HOST_CLUB_FIELDS } from '@/lib/hosts/profile'
import { logger } from '@/lib/logger'
import type { GHLContact } from '@/types'
import type { SyncContext } from './types'

export async function syncHostClubFromGhl({ userId, contact, ctx }: { userId: string; contact: GHLContact; ctx: SyncContext }): Promise<void> {
  const log = logger.child({ requestId: ctx.requestId, userId, action: 'host_club_sync' })
  try {
    const values = await getContactCustomFieldValues(contact, Object.values(HOST_CLUB_FIELD_KEYS))
    if (Object.keys(values).length === 0) return
    const { data, error } = await ctx.supabase.from('host_profiles').select('club_name, club_website, club_town').eq('member_id', userId).maybeSingle()
    if (error) throw new Error(error.message)
    const updates: Record<string, string> = {}
    for (const field of HOST_CLUB_FIELDS) {
      const incoming = values[HOST_CLUB_FIELD_KEYS[field]]
      if (incoming && incoming !== (data?.[field] ?? '')) updates[field] = incoming
    }
    if (Object.keys(updates).length === 0) return
    const saved = await ctx.supabase
      .from('host_profiles')
      .upsert({ member_id: userId, ...updates, updated_at: new Date().toISOString() }, { onConflict: 'member_id' })
    if (saved.error) throw new Error(saved.error.message)
    log.info('Host club synced from GHL', { metadata: { fields: Object.keys(updates) } })
  } catch (err) {
    log.warn('Host club sync failed', { errorMessage: String(err) })
  }
}
