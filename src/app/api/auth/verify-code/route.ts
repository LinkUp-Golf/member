// ============================================================
// POST /api/auth/verify-code
// Step two of signing in: { code } → the session, in cookies. The address is
// the one the code was sent to, found through the challenge cookie.
// ============================================================

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { cookies } from 'next/headers'
import { rateLimit } from '@/lib/rateLimit'
import { logger, auditLog } from '@/lib/logger'
import { createAdminClient, createRouteHandlerClient } from '@/lib/supabase-server'
import { CHALLENGE_COOKIE, parseCode, redeemCode } from '@/lib/auth/login-code'
import { DEVICE_COOKIE, DEVICE_DAYS, rememberDevice } from '@/lib/auth/trusted-device'
import { checkSignInAccess, signIn } from '@/lib/auth/sign-in'
import { lapsedMemberPath } from '@/lib/billing/lapsed'

export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const requestId = randomUUID()
  const reqLog = logger.child({ requestId, action: 'login_code_verify' })
  const reply = (body: unknown, status = 200) =>
    NextResponse.json(body, { status, headers: { 'X-Request-Id': requestId, 'Cache-Control': 'no-store' } })

  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? request.headers.get('x-real-ip')
    ?? 'unknown'
  if (!rateLimit(`verify-code:${ip}`, { windowMs: 15 * 60_000, max: 30 }).allowed) {
    return reply({ error: 'Too many attempts. Please wait before trying again.' }, 429)
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const code = parseCode(body?.code)
  if (!code) return reply({ error: 'Enter the 6-digit code from your email.' }, 400)

  try {
    const admin = createAdminClient()
    const cookieStore = cookies()
    const email = await redeemCode(admin, cookieStore.get(CHALLENGE_COOKIE)?.value, code)
    if (!email) {
      auditLog('LOGIN_DENIED', { requestId, metadata: { reason: 'wrong_or_expired_code' } })
      return reply({ error: 'That code is wrong or has expired. Check the latest email, or send a new code.' }, 400)
    }

    // Checked again: things can change between the email and the code.
    const access = await checkSignInAccess(admin, email, requestId)
    const result = access.kind !== 'allowed'
      ? access
      : await signIn({
          admin,
          session: createRouteHandlerClient(cookieStore),
          email,
          contact: access.contact,
          member: access.member,
          method: 'email_code',
          requestId,
        })

    switch (result.kind) {
      case 'signed_in': {
        // An admin is never remembered; the device also forgets whoever it
        // remembered before.
        const device = await rememberDevice(admin, result.member, email)
        cookieStore.set(DEVICE_COOKIE, device ?? '', {
          httpOnly: true,
          secure: process.env.NODE_ENV === 'production',
          sameSite: 'lax',
          path: '/api/auth',
          maxAge: device ? DEVICE_DAYS * 86_400 : 0,
        })
        return reply({ signedIn: true, redirectTo: result.landing })
      }
      case 'suspended':
        return reply({ suspended: true })
      // Proved who they are, but no session: Update card, Join again or Contact us.
      case 'lapsed':
        return reply({ goTo: await lapsedMemberPath(result.memberId) })
      case 'revoked':
      case 'denied':
        return reply({ revoked: true })
      case 'conflict':
      case 'no_account':
        return reply({ error: 'We couldn’t match that email to your account. Please contact LinkUp Golf.' }, 409)
      default:
        return reply({ error: 'We couldn’t sign you in. Please send a new code and try again.' }, 500)
    }
  } catch (err) {
    reqLog.error('Unexpected error', { errorMessage: String(err) })
    return reply({ error: 'Something went wrong. Please try again.' }, 500)
  }
}
