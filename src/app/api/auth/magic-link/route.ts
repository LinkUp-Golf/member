// ============================================================
// POST /api/auth/magic-link
// GHL membership gate only — does NOT send the magic link.
//
// Returns { allowed: true } when the email has an active GHL
// membership tag. The login page then calls Supabase signInWithOtp
// client-side so the PKCE code_verifier is stored in the browser
// (its correct location), not in a server-side cookie.
// ============================================================

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { getContactByEmail } from '@/lib/ghl/client'
import { authRateLimit } from '@/lib/rateLimit'
import { validateEmail } from '@/lib/validation'
import { logger, auditLog } from '@/lib/logger'
import { hasPartnerTag, hasHostTag } from '@/lib/ghl/tags'
import { createAdminClient } from '@/lib/supabase-server'
import { adoptChangedEmail } from '@/lib/sync/email-change'
import { moveSignInEmail } from '@/lib/sync/sign-in-email'
import { becomesFormerMember, formerMemberShutOut, FORMER_MEMBER_STATUS } from '@/lib/auth/former-member'

// Intentionally vague — prevents email enumeration
const GENERIC_OK = { allowed: true }
const GENERIC_DENY = { allowed: false }

export async function POST(request: NextRequest) {
  const requestId = randomUUID()
  const reqLog = logger.child({ requestId, action: 'magic_link_gate' })

  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? request.headers.get('x-real-ip')
    ?? 'unknown'

  const limit = authRateLimit(ip)
  if (!limit.allowed) {
    reqLog.warn('Rate limit hit', { metadata: { ip } })
    return NextResponse.json(
      { error: 'Too many login attempts. Please wait before trying again.' },
      { status: 429, headers: { 'Retry-After': String(Math.ceil((limit.resetAt - Date.now()) / 1000)), 'X-Request-Id': requestId } }
    )
  }

  let body: unknown
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400, headers: { 'X-Request-Id': requestId } })
  }

  const { email } = body as Record<string, unknown>
  const emailResult = validateEmail(email)
  if (!emailResult.valid) {
    return NextResponse.json({ error: emailResult.errors[0] }, { status: 400, headers: { 'X-Request-Id': requestId } })
  }

  const normalizedEmail = (email as string).toLowerCase().trim()

  try {
    const adminClient = createAdminClient()

    // ---- Returning member check ---------------------------------
    // A row in members means this email has completed the full auth
    // flow at least once (magic link click → callback → syncMember).
    // Skip the GHL gate and generate a silent OTP — no email sent.
    const { data: existingMember } = await adminClient
      .from('members')
      .select('id, membership_status, membership_start_date, is_admin')
      .eq('email', normalizedEmail)
      .maybeSingle()

    if (existingMember) {
      // Re-check GHL even for returning members. Being in GHL is what lets
      // someone sign in — any contact, member or not; their tags only decide
      // what they can reach once inside (isGuestOnly). A contact deleted from
      // GHL is the one way back out.
      const contact = await getContactByEmail(normalizedEmail)
      const tags = contact?.tags ?? []
      const hasAccess = !!contact
      // A referral-partner / host role tag grants login independent of golf
      // membership status — so it overrides a 'suspended' membership too.
      const hasRole = hasPartnerTag(tags) || hasHostTag(tags)

      // Block suspended accounts — unless they hold a role tag.
      if (existingMember.membership_status === 'suspended' && !hasRole) {
        auditLog('LOGIN_DENIED', { requestId, metadata: { reason: 'account_suspended', memberId: existingMember.id } })
        return NextResponse.json(
          { allowed: false, suspended: true },
          { headers: { 'X-Request-Id': requestId } }
        )
      }

      if (!hasAccess) {
        auditLog('LOGIN_DENIED', { requestId, metadata: { reason: 'ghl_contact_missing_returning_member' } })
        return NextResponse.json(
          { allowed: false, revoked: true },
          { headers: { 'X-Request-Id': requestId } }
        )
      }

      // A former member — every access tag removed in GHL — is let in only
      // while they still have a round ahead. Read from the live tags, since
      // the row may not have been synced since the tag came off.
      const former = !existingMember.is_admin && becomesFormerMember(tags, existingMember)
      if (former && await formerMemberShutOut(adminClient, existingMember.id, {
        membership_status: FORMER_MEMBER_STATUS,
      })) {
        auditLog('LOGIN_DENIED', { requestId, metadata: { reason: 'membership_ended', memberId: existingMember.id } })
        return NextResponse.json(
          { allowed: false, revoked: true },
          { headers: { 'X-Request-Id': requestId } }
        )
      }

      const link = () => adminClient.auth.admin.generateLink({ type: 'magiclink', email: normalizedEmail })
      let { data: linkData, error: linkError } = await link()

      // The address signs in as someone other than this member: their email
      // was changed in GHL before the sign-in moved with it. Move it now.
      if (linkData?.user && linkData.user.id !== existingMember.id) {
        if (existingMember.is_admin || !(await moveSignInEmail(adminClient, existingMember.id, normalizedEmail))) {
          reqLog.error('Sign-in address belongs to a different account', { metadata: { memberId: existingMember.id } })
          return NextResponse.json(
            { error: 'We couldn’t match that email to your account. Please contact LinkUp Golf.' },
            { status: 409, headers: { 'X-Request-Id': requestId } }
          )
        }
        ;({ data: linkData, error: linkError } = await link())
      }

      if (!linkError && linkData?.properties?.hashed_token) {
        auditLog('SILENT_LOGIN', { requestId, metadata: { method: 'returning_member' } })
        return NextResponse.json(
          { returning: true, token_hash: linkData.properties.hashed_token },
          { headers: { 'X-Request-Id': requestId } }
        )
      }

      // generateLink failed unexpectedly — fall through to normal flow
      reqLog.warn('generateLink failed for returning member, falling through', { errorMessage: linkError?.message })
    }

    // ---- New user: GHL contact gate ----------------------------
    // Anyone GHL knows may sign in. A non-member lands as a guest and is shown
    // how to become a member (see @/lib/auth/guest-paths).
    const contact = await getContactByEmail(normalizedEmail)
    const hasAccess = !!contact

    auditLog('LOGIN_ATTEMPT', { requestId, metadata: { hasAccess, hasContact: !!contact } })

    if (!hasAccess) {
      auditLog('LOGIN_DENIED', { requestId, metadata: { reason: 'no_ghl_contact' } })
      return NextResponse.json(GENERIC_DENY, { headers: { 'X-Request-Id': requestId } })
    }

    // A member under another address: move their sign-in to this one first, or
    // Supabase would make them an empty second account.
    if ((await adoptChangedEmail(adminClient, contact, normalizedEmail, requestId)) === 'failed') {
      reqLog.error('Member’s changed email could not be moved', { ghlContactId: contact.id })
      return NextResponse.json(
        { error: 'We couldn’t match that email to your account. Please contact LinkUp Golf.' },
        { status: 409, headers: { 'X-Request-Id': requestId } }
      )
    }

    auditLog('LOGIN_SUCCESS', { requestId, ghlContactId: contact?.id, metadata: { method: 'magic_link_gate' } })
    return NextResponse.json(GENERIC_OK, { headers: { 'X-Request-Id': requestId } })
  } catch (err) {
    reqLog.error('Unexpected error', { errorMessage: String(err) })
    return NextResponse.json(
      { error: 'Something went wrong. Please try again.' },
      { status: 500, headers: { 'X-Request-Id': requestId } }
    )
  }
}
