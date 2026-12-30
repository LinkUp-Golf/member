// Who may sign in, and signing them in. Shared by the route that sends a code
// and the one that checks it. The session is set in cookies here, on the
// server: no sign-in token is ever sent to a browser. Server-only.
//
// The rules mirror /api/auth/callback and /auth/confirm; keep the three in step.

import type { SupabaseClient } from '@supabase/supabase-js'
import { getContactByEmail } from '@/lib/ghl/client'
import { hasPartnerTag, hasHostTag } from '@/lib/ghl/tags'
import { syncMember } from '@/lib/sync'
import { adoptChangedEmail } from '@/lib/sync/email-change'
import { moveSignInEmail } from '@/lib/sync/sign-in-email'
import { becomesFormerMember, formerMemberShutOut, FORMER_MEMBER_STATUS } from '@/lib/auth/former-member'
import { workspaceLandingPath } from '@/lib/auth/landing'
import { logActivity } from '@/lib/activity/log'
import { auditLog, logger } from '@/lib/logger'
import { DEFAULT_LANDING_PATH } from '@/lib/constants'
import type { GHLContact } from '@/types'

export interface SignInMember {
  id: string
  membership_status: string
  membership_start_date: string | null
  is_admin: boolean | null
}

export type SignInAccess =
  | { kind: 'allowed'; contact: GHLContact; member: SignInMember | null }
  /**
   * A former member with no round ahead. Not let in, but sent a code all the
   * same: once they've proved the address, lapsedMemberPath says where to go.
   */
  | { kind: 'lapsed'; memberId: string }
  | { kind: 'denied' | 'suspended' | 'revoked' | 'conflict' }

async function loadMember(admin: SupabaseClient, email: string): Promise<SignInMember | null> {
  const { data, error } = await admin
    .from('members')
    .select('id, membership_status, membership_start_date, is_admin')
    .eq('email', email)
    .maybeSingle()
  if (error) throw new Error(error.message)
  return data as SignInMember | null
}

/**
 * Whether this address may sign in. Any GHL contact may, member or not; their
 * tags decide what they reach once inside. Throws if the members table can't
 * be read.
 */
export async function checkSignInAccess(
  admin: SupabaseClient,
  email: string,
  requestId: string,
): Promise<SignInAccess> {
  const deny = (reason: string, memberId?: string) =>
    auditLog('LOGIN_DENIED', { requestId, metadata: { reason, ...(memberId ? { memberId } : {}) } })

  let member = await loadMember(admin, email)
  const contact = await getContactByEmail(email)

  if (!member && contact) {
    // A member under another address: move their sign-in to this one first, or
    // they'd be made an empty second account.
    const adopted = await adoptChangedEmail(admin, contact, email, requestId)
    if (adopted === 'failed') {
      logger.error('Member’s changed email could not be moved', { requestId, ghlContactId: contact.id })
      return { kind: 'conflict' }
    }
    if (adopted === 'moved') member = await loadMember(admin, email)
  }

  const tags = contact?.tags ?? []

  // A role tag grants sign-in whatever the golf membership says.
  if (member?.membership_status === 'suspended' && !hasPartnerTag(tags) && !hasHostTag(tags)) {
    deny('account_suspended', member.id)
    return { kind: 'suspended' }
  }

  if (!contact) {
    deny(member ? 'ghl_contact_missing_returning_member' : 'no_ghl_contact', member?.id)
    return { kind: member ? 'revoked' : 'denied' }
  }

  // A former member is let in only while they have a round ahead. Read from
  // the live tags: the row may not have been synced since the tag came off.
  if (
    member && !member.is_admin && becomesFormerMember(tags, member) &&
    (await formerMemberShutOut(admin, member.id, { membership_status: FORMER_MEMBER_STATUS }))
  ) {
    deny('membership_ended', member.id)
    return { kind: 'lapsed', memberId: member.id }
  }

  return { kind: 'allowed', contact, member }
}

export type SignInResult =
  | { kind: 'signed_in'; member: { id: string; is_admin: boolean | null }; landing: string }
  | { kind: 'lapsed'; memberId: string }
  | { kind: 'suspended' | 'conflict' | 'no_account' | 'failed' }

/**
 * Signs in an address whose owner has just been proved, by a code or a
 * remembered device. Never call it on an email somebody only typed.
 */
export async function signIn(opts: {
  admin: SupabaseClient
  /** The route handler client: its cookies become the session. */
  session: SupabaseClient
  email: string
  contact: GHLContact
  member: SignInMember | null
  method: 'email_code' | 'trusted_device'
  requestId: string
}): Promise<SignInResult> {
  const { admin, session, email, contact, member, method, requestId } = opts
  const link = () => admin.auth.admin.generateLink({ type: 'magiclink', email })

  let { data, error } = await link()

  if ((error || !data?.properties?.hashed_token) && !member) {
    // Nobody in Supabase yet: make them, confirmed, since the code proved it.
    const { error: createError } = await admin.auth.admin.createUser({ email, email_confirm: true })
    if (createError && !/already|registered|exists/i.test(createError.message)) {
      logger.error('Sign-in user could not be created', { requestId, errorMessage: createError.message })
      return { kind: 'failed' }
    }
    ;({ data, error } = await link())
  }

  // The address signs in as someone other than this member: their email was
  // changed in GHL before the sign-in moved with it. Move it now.
  if (member && data?.user && data.user.id !== member.id) {
    if (member.is_admin || !(await moveSignInEmail(admin, member.id, email)).moved) {
      logger.error('Sign-in address belongs to a different account', { requestId, metadata: { memberId: member.id } })
      return { kind: 'conflict' }
    }
    ;({ data, error } = await link())
    if (data?.user && data.user.id !== member.id) return { kind: 'conflict' }
  }

  const tokenHash = data?.properties?.hashed_token
  const userId = data?.user?.id
  if (error || !tokenHash || !userId) {
    logger.error('Sign-in link could not be made', { requestId, errorMessage: error?.message })
    return { kind: 'failed' }
  }

  // Everything that can refuse them comes before the session exists.
  await syncMember({ contact, userId, ctx: { supabase: admin, requestId } })
  const { data: row, error: rowError } = await admin
    .from('members')
    .select('id, membership_status, home_course_id, is_admin')
    .eq('id', userId)
    .maybeSingle()
  if (rowError) return { kind: 'failed' }
  if (!row) {
    logger.error('Signing in with no member row', { requestId, userId, ghlContactId: contact.id })
    return { kind: 'no_account' }
  }
  const tags = contact.tags ?? []
  if (row.membership_status === 'suspended' && !hasPartnerTag(tags) && !hasHostTag(tags)) return { kind: 'suspended' }
  if (await formerMemberShutOut(admin, userId, row)) return { kind: 'lapsed', memberId: userId }

  const { error: verifyError } = await session.auth.verifyOtp({ token_hash: tokenHash, type: 'email' })
  if (verifyError) {
    logger.error('Session could not be set', { requestId, userId, errorMessage: verifyError.message })
    return { kind: 'failed' }
  }

  await admin.from('members').update({ last_sign_in: new Date().toISOString() }).eq('id', userId)
  void logActivity({
    memberId: userId,
    action: 'signed_in',
    courseId: row.home_course_id ?? null,
    path: '/login',
    metadata: { method },
  })
  auditLog(method === 'trusted_device' ? 'SILENT_LOGIN' : 'LOGIN_SUCCESS', {
    requestId,
    userId,
    ghlContactId: contact.id,
    metadata: { method },
  })

  const workspace = row.home_course_id ? null : await workspaceLandingPath(admin as never, userId)
  return {
    kind: 'signed_in',
    member: { id: userId, is_admin: row.is_admin },
    landing: workspace ?? DEFAULT_LANDING_PATH,
  }
}
