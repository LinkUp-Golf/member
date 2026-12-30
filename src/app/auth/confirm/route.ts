export const dynamic = 'force-dynamic'

// ============================================================
// GET /auth/confirm?token_hash=...&type=email
// Handler for admin-GENERATED copy-paste login links
// (see /api/admin/magic-link/generate).
//
// Authenticates via verifyOtp(token_hash) rather than the PKCE
// code exchange used by /api/auth/callback — admin-generated links
// have no browser-stored code_verifier, so the code flow can't work.
// This is the same token_hash primitive the returning-member login
// already relies on (login page verifyOtp).
//
// Phase 2 (GHL membership + suspension gate) intentionally mirrors
// src/app/api/auth/callback/route.ts — keep the two in sync. The
// existing callback is deliberately left untouched.
// ============================================================

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import type { EmailOtpType } from '@supabase/supabase-js'
import { cookies } from 'next/headers'
import { createRouteHandlerClient, createAdminClient } from '@/lib/supabase-server'
import { logActivity } from '@/lib/activity/log'
import { getContactByEmail } from '@/lib/ghl/client'
import { hasPartnerTag, hasHostTag } from '@/lib/ghl/tags'
import { workspaceLandingPath } from '@/lib/auth/landing'
import { formerMemberShutOut } from '@/lib/auth/former-member'
import { lapsedMemberPath } from '@/lib/billing/lapsed'
import { syncMember } from '@/lib/sync'
import { safeRedirectPath } from '@/lib/utils'
import { logger, auditLog } from '@/lib/logger'

export async function GET(request: NextRequest) {
  const requestId = randomUUID()
  const reqLog = logger.child({ requestId, action: 'auth_confirm' })

  const url = new URL(request.url)
  const tokenHash = url.searchParams.get('token_hash')
  // Whitelist the OTP type rather than trusting the query string — prevents
  // /auth/confirm from being used as a verification oracle for other OTP
  // types (recovery, email_change, …). Magic-link tokens verify as 'email'.
  const rawType = url.searchParams.get('type')
  const type: EmailOtpType = rawType === 'magiclink' ? 'magiclink' : 'email'
  const next = safeRedirectPath(url.searchParams.get('next'))

  if (!tokenHash) {
    reqLog.warn('No token_hash in confirm URL')
    return NextResponse.redirect(new URL('/auth/error?reason=no_code', request.url))
  }

  const cookieStore = cookies()
  const supabase = createRouteHandlerClient(cookieStore)

  // ---- Phase 0: already signed in on this device? -------------
  // Verifying would quietly replace whoever is signed in here with whoever
  // the link is for. An admin opening a member's generated link on their own
  // phone did exactly that, couldn't sign out of the member's account, and
  // was left with the server and the browser client disagreeing about who
  // was signed in — the Admin entry vanished and /admin bounced them back to
  // the member app. So a signed-in device is asked first, before the
  // single-use token is spent: /auth/switch-account offers to copy the link
  // (for an Incognito tab or the member) or to sign out and continue, which
  // comes back here with switch=1.
  if (url.searchParams.get('switch') !== '1') {
    const { data: { user: current } } = await supabase.auth.getUser()
    if (current) {
      reqLog.info('Login link opened on a signed-in device — asking first', { userId: current.id })
      const ask = new URL('/auth/switch-account', request.url)
      ask.search = url.search
      return NextResponse.redirect(ask)
    }
  }

  // ---- Phase 1: verify token_hash → Supabase session ----------
  const { data: { user }, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type })

  if (error || !user || !user.email) {
    reqLog.warn('OTP verification failed', { errorMessage: error?.message })
    return NextResponse.redirect(new URL('/auth/error?reason=invalid_code', request.url))
  }

  reqLog.info('Session established', { userId: user.id })

  // ---- Phase 2: GHL authorization ----------------------------
  // A GHL contact is what lets someone in — member or not. A non-member is a
  // guest once inside (isGuestOnly) and is shown how to become a member.
  const contact = await getContactByEmail(user.email)
  const authorized = !!contact

  if (!authorized) {
    reqLog.warn('GHL auth failed at confirm — destroying session', {
      userId: user.id,
      metadata: { hasContact: !!contact },
    })
    auditLog('LOGIN_DENIED', {
      requestId,
      userId: user.id,
      metadata: { reason: 'ghl_contact_missing_at_confirm', hasContact: !!contact },
    })
    await supabase.auth.signOut()
    return NextResponse.redirect(new URL('/membership-required', request.url))
  }

  // ---- Sync member record + stamp last_sign_in ---------------
  const adminClient = createAdminClient()
  if (contact) {
    await syncMember({
      contact,
      userId: user.id,
      ctx: { supabase: adminClient, requestId },
    })
  }

  // ---- Suspension check --------------------------------------
  const { data: memberRecord, error: memberError } = await adminClient
    .from('members')
    .select('membership_status, home_course_id, is_admin')
    .eq('id', user.id)
    .maybeSingle()

  // Nobody's account: the sync couldn't make them a member row (their GHL
  // contact belongs to a member under another email). Every request would be
  // refused, so say so here rather than open an empty app.
  if (!memberRecord && !memberError) {
    reqLog.error('Signed in with no member row — destroying session', { userId: user.id, ghlContactId: contact?.id })
    await supabase.auth.signOut()
    return NextResponse.redirect(new URL('/auth/error?reason=no_account', request.url))
  }

  // A role tag (referral-partner / host) grants access independent of golf
  // membership status, so it overrides a 'suspended' membership at login too.
  const tags = contact?.tags ?? []
  const hasRole = hasPartnerTag(tags) || hasHostTag(tags)

  if (memberRecord?.membership_status === 'suspended' && !hasRole) {
    reqLog.warn('Suspended member attempted login — destroying session', { userId: user.id })
    auditLog('LOGIN_DENIED', { requestId, userId: user.id, metadata: { reason: 'account_suspended' } })
    await supabase.auth.signOut()
    return NextResponse.redirect(new URL('/auth/error?reason=suspended', request.url))
  }

  // A former member gets in only while they still have a round ahead.
  if (await formerMemberShutOut(adminClient, user.id, memberRecord)) {
    reqLog.info('Former member with no round ahead attempted login — destroying session', { userId: user.id })
    auditLog('LOGIN_DENIED', { requestId, userId: user.id, metadata: { reason: 'membership_ended' } })
    await supabase.auth.signOut()
    return NextResponse.redirect(new URL(await lapsedMemberPath(user.id), request.url))
  }

  await adminClient
    .from('members')
    .update({ last_sign_in: new Date().toISOString() })
    .eq('id', user.id)

  // Same moment, recorded as activity so the usage report has a live source
  // for sign-ins rather than only the backfilled last_sign_in snapshot.
  void logActivity({
    memberId: user.id,
    action: 'signed_in',
    courseId: memberRecord?.home_course_id ?? null,
    path: '/login',
    metadata: { method: 'magic_link_confirm' },
  })

  auditLog('LOGIN_SUCCESS', {
    requestId,
    userId: user.id,
    ghlContactId: contact?.id,
    metadata: { method: 'magic_link_confirm' },
  })

  // A non-member (no home course) lands in their workspace, not the member app.
  if (!memberRecord?.home_course_id && !next.startsWith('/partner') && !next.startsWith('/host')) {
    const dest = await workspaceLandingPath(adminClient, user.id)
    if (dest) return NextResponse.redirect(new URL(dest, request.url))
  }

  return NextResponse.redirect(new URL(next, request.url))
}
