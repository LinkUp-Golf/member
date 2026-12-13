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
// A refusal says why (`reason`), and the bulk sync lists it: Ken Hamlet's move
// was refused silently on 2026-12-12, sync after sync, and the reason was only
// in the server logs.
//
// Server-only (service-role client).
// ============================================================

import type { SupabaseClient } from '@supabase/supabase-js'
import { logger } from '@/lib/logger'

export type SignInEmailMove = { moved: true } | { moved: false; reason: string }

const refused = (reason: string): SignInEmailMove => ({ moved: false, reason })

/** The address an empty account is parked on when it can't be deleted. */
export function releasedAddress(userId: string): string {
  return `released-${userId}@linkup.invalid`
}

const isTaken = (error: { code?: string; message: string }) =>
  /already|registered|exists/i.test(`${error.code ?? ''} ${error.message}`)

/**
 * Makes `newEmail` the address this member signs in with. Refused, with
 * nothing changed for the member, when it belongs to another member or
 * Supabase refused. An empty user left holding the address (one with no member
 * row) is removed, or, where Supabase won't delete it, moved off the address:
 * it has nothing, and it is what the bug above leaves behind.
 */
export async function moveSignInEmail(
  admin: SupabaseClient,
  userId: string,
  newEmail: string,
): Promise<SignInEmailMove> {
  const log = logger.child({ userId, action: 'sign_in_email' })
  try {
    const { data: other, error: otherError } = await admin
      .from('members')
      .select('id')
      .eq('email', newEmail)
      .neq('id', userId)
      .maybeSingle()
    if (otherError) return refused(`members table unreadable: ${otherError.message}`)
    if (other) {
      log.warn('New email belongs to another member — sign-in email not moved', { metadata: { otherMemberId: other.id } })
      return refused('another member already has this address')
    }

    const move = () => admin.auth.admin.updateUserById(userId, { email: newEmail, email_confirm: true })
    const { error } = await move()
    if (!error) {
      log.info('Sign-in email moved to the one in GHL')
      return { moved: true }
    }
    // Another Supabase user may hold it. Supabase used to say so ("already
    // registered"); it now answers a taken address with a bare 500 "Error
    // updating user" (unexpected_failure, reproduced on staging 2026-12-12),
    // so after any refusal, look for who holds the address.
    const holderId = await findUserIdByEmail(admin, newEmail)
    if (!holderId) {
      log.warn('Sign-in email not moved', { errorMessage: error.message })
      return refused(
        isTaken(error)
          ? 'another login holds this address and could not be found'
          : `Supabase refused the change: ${error.message}`,
      )
    }
    if (holderId === userId) return { moved: true }

    const { data: row, error: rowError } = await admin.from('members').select('id').eq('id', holderId).maybeSingle()
    if (rowError) return refused(`members table unreadable: ${rowError.message}`)
    if (row) {
      log.warn('New email is another account’s sign-in — not moved', { metadata: { holderId } })
      return refused('another member’s login uses this address')
    }

    // The empty account: delete it, or, where Supabase won't (something still
    // refers to it), take the address off it. Either frees the address.
    const { error: deleteError } = await admin.auth.admin.deleteUser(holderId)
    if (deleteError) {
      log.warn('Empty sign-in holding the new email could not be removed — releasing its address', { metadata: { holderId }, errorMessage: deleteError.message })
      const { error: releaseError } = await admin.auth.admin.updateUserById(holderId, {
        email: releasedAddress(holderId),
        email_confirm: true,
      })
      if (releaseError) {
        return refused(`an empty login holds this address and could not be removed (${deleteError.message}) or released (${releaseError.message})`)
      }
    }
    const { error: retryError } = await move()
    if (retryError) {
      log.warn('Sign-in email not moved after freeing it', { errorMessage: retryError.message })
      return refused(`Supabase refused the change after the address was freed: ${retryError.message}`)
    }
    log.info('Sign-in email moved to the one in GHL; empty account cleared', { metadata: { holderId, deleted: !deleteError } })
    return { moved: true }
  } catch (err) {
    log.warn('Sign-in email move failed', { errorMessage: String(err) })
    return refused(`unexpected error: ${String(err)}`)
  }
}

/**
 * The Supabase user signing in with this address, found by listing users.
 * Not generateLink: for an address nobody has, it makes a user.
 */
export async function findUserIdByEmail(admin: SupabaseClient, email: string): Promise<string | null> {
  email = email.trim().toLowerCase()
  const perPage = 1000
  for (let page = 1; page <= 20; page++) {
    const { data, error } = await admin.auth.admin.listUsers({ page, perPage })
    if (error || !data) return null
    const hit = data.users.find(u => (u.email ?? '').toLowerCase() === email)
    if (hit) return hit.id
    if (data.users.length < perPage) return null
  }
  return null
}
