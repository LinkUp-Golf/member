// ============================================================
// A member whose email was changed in GHL.
//
// Email is GHL's (docs/decisions.md), but signing in is Supabase's, and the
// member row points at one Supabase user. Changing the address in GHL used to
// change neither: signing in with the new one made a second, empty Supabase
// user with no member row behind it — no host menu, every request refused —
// and signing in with the old one was turned away because GHL no longer had it
// (2026-11-30: the Santaluz host). So the sign-in address moves with it.
//
// Server-only (service-role client).
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { logger } from '@/lib/logger'

/**
 * Makes `newEmail` the address this member signs in with. False, with nothing
 * changed for the member, when it belongs to another member or Supabase
 * refused. An empty user left holding the address (one with no member row) is
 * removed: it has nothing, and it is what the bug above leaves behind.
 */
export async function moveSignInEmail(
  admin: SupabaseClient,
  userId: string,
  newEmail: string,
): Promise<boolean> {
  const log = logger.child({ userId, action: 'sign_in_email' })
  try {
    const { data: other, error: otherError } = await admin
      .from('members')
      .select('id')
      .eq('email', newEmail)
      .neq('id', userId)
      .maybeSingle()
    if (otherError) return false
    if (other) {
      log.warn('New email belongs to another member — sign-in email not moved', { metadata: { otherMemberId: other.id } })
      return false
    }

    const move = () => admin.auth.admin.updateUserById(userId, { email: newEmail, email_confirm: true })
    const { error } = await move()
    if (!error) {
      log.info('Sign-in email moved to the one in GHL')
      return true
    }
    if (!/already|registered|exists/i.test(`${error.code ?? ''} ${error.message}`)) {
      log.warn('Sign-in email not moved', { errorMessage: error.message })
      return false
    }

    // Another Supabase user holds it. generateLink is the one admin call that
    // names a user by address; the link itself is thrown away.
    const { data: link } = await admin.auth.admin.generateLink({ type: 'magiclink', email: newEmail })
    const holderId = link?.user?.id
    if (!holderId) return false
    if (holderId === userId) return true

    const { data: row, error: rowError } = await admin.from('members').select('id').eq('id', holderId).maybeSingle()
    if (rowError || row) {
      log.warn('New email is another account’s sign-in — not moved', { metadata: { holderId } })
      return false
    }
    const { error: deleteError } = await admin.auth.admin.deleteUser(holderId)
    if (deleteError) {
      log.warn('Empty sign-in holding the new email could not be removed', { metadata: { holderId }, errorMessage: deleteError.message })
      return false
    }
    const { error: retryError } = await move()
    if (retryError) {
      log.warn('Sign-in email not moved after removing the empty one', { errorMessage: retryError.message })
      return false
    }
    log.info('Sign-in email moved to the one in GHL; empty account removed', { metadata: { holderId } })
    return true
  } catch (err) {
    log.warn('Sign-in email move failed', { errorMessage: String(err) })
    return false
  }
}
