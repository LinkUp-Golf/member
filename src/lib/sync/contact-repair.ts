// ============================================================
// Re-finding a member whose GHL contact id no longer exists.
//
// GHL hands out a new contact id when contacts are merged, or when one is
// deleted and the person is added again. The member row keeps the old id, so
// every check by id answers "not found" — which read as "membership ended"
// and signed the member out on every visit, though GHL still has them under
// their email (2026-11-29: three members on staging, Greg's own test account
// among them).
//
// Before treating a missing contact as a former member, look the member up by
// email. If GHL has them, point the row at the contact GHL has now and carry
// on. Server-only (service-role client).
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { getContactByEmail } from '@/lib/ghl/client'
import { logger } from '@/lib/logger'
import type { GHLContact } from '@/types'

/**
 * Finds the member's current GHL contact by their email and stores its id on
 * the member row. Null when GHL has no contact for that email either (they
 * really are gone) or when the row can't be read or written.
 */
export async function repairContactId(
  admin: SupabaseClient,
  memberId: string,
  staleContactId: string | null,
): Promise<GHLContact | null> {
  try {
    const { data: row } = await admin.from('members').select('email').eq('id', memberId).maybeSingle()
    const email = (row?.email as string | undefined)?.trim()
    if (!email) return null

    const contact = await getContactByEmail(email)
    if (!contact?.id || contact.id === staleContactId) return null

    const { error } = await admin
      .from('members')
      .update({ ghl_contact_id: contact.id, updated_at: new Date().toISOString() })
      .eq('id', memberId)
    if (error) {
      logger.warn('GHL contact repair: could not save the new id', { action: 'ghl_contact_repair', metadata: { memberId }, errorMessage: error.message })
      return null
    }
    logger.info('GHL contact repaired by email', { action: 'ghl_contact_repair', metadata: { memberId, from: staleContactId, to: contact.id } })
    return contact
  } catch (err) {
    logger.warn('GHL contact repair failed', { action: 'ghl_contact_repair', metadata: { memberId }, errorMessage: String(err) })
    return null
  }
}
