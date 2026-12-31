// ============================================================
// POST /api/auth/magic-link
// Step one of signing in: { email } → a 6-digit code by email, typed on the
// same screen and checked by /api/auth/verify-code. A remembered device is
// signed in straight away.
//
// Never answers with anything that signs someone in. Until 2026-11-30 it
// returned a token_hash for any known email, so typing a member's address, an
// admin's included, signed you in as them.
// ============================================================

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { cookies } from 'next/headers'
import { authRateLimit } from '@/lib/rateLimit'
import { validateEmail } from '@/lib/validation'
import { logger, auditLog } from '@/lib/logger'
import { createAdminClient, createRouteHandlerClient } from '@/lib/supabase-server'
import { sendEmail } from '@/lib/email/client'
import { CHALLENGE_COOKIE, CODE_MINUTES, issueCode } from '@/lib/auth/login-code'
import { renderLoginCodeEmail } from '@/lib/auth/login-code-email'
import { DEVICE_COOKIE, isTrustedDevice } from '@/lib/auth/trusted-device'
import { checkSignInAccess, signIn } from '@/lib/auth/sign-in'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store' // else Supabase reads are cached for a year (CLAUDE.md, gotcha 7)

export async function POST(request: NextRequest) {
  const requestId = randomUUID()
  const reqLog = logger.child({ requestId, action: 'login_code_request' })
  const reply = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
    NextResponse.json(body, {
      status,
      headers: { 'X-Request-Id': requestId, 'Cache-Control': 'no-store', ...headers },
    })
  const conflict = () =>
    reply({ error: 'We couldn’t match that email to your account. Please contact LinkUp Golf.' }, 409)

  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim()
    ?? request.headers.get('x-real-ip')
    ?? 'unknown'

  const limit = authRateLimit(ip)
  if (!limit.allowed) {
    reqLog.warn('Rate limit hit', { metadata: { ip } })
    return reply(
      { error: 'Too many login attempts. Please wait before trying again.' },
      429,
      { 'Retry-After': String(Math.ceil((limit.resetAt - Date.now()) / 1000)) },
    )
  }

  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null
  const emailResult = validateEmail(body?.email)
  if (!emailResult.valid) return reply({ error: emailResult.errors[0] }, 400)
  const email = (body!.email as string).toLowerCase().trim()

  try {
    const admin = createAdminClient()
    const access = await checkSignInAccess(admin, email, requestId)
    auditLog('LOGIN_ATTEMPT', { requestId, metadata: { outcome: access.kind } })

    if (access.kind === 'suspended') return reply({ suspended: true })
    if (access.kind === 'revoked') return reply({ revoked: true })
    if (access.kind === 'conflict') return conflict()

    const cookieStore = cookies()

    if (access.kind === 'allowed' && access.member) {
      const device = cookieStore.get(DEVICE_COOKIE)?.value
      if (await isTrustedDevice(admin, device, access.member, email)) {
        const result = await signIn({
          admin,
          session: createRouteHandlerClient(cookieStore),
          email,
          contact: access.contact,
          member: access.member,
          method: 'trusted_device',
          requestId,
        })
        if (result.kind === 'signed_in') return reply({ signedIn: true, redirectTo: result.landing })
        if (result.kind === 'suspended') return reply({ suspended: true })
        if (result.kind === 'conflict') return conflict()
        // Anything else: fall back to a code.
      }
    }

    // An address GHL doesn't know gets the same answer and no email. A lapsed
    // member gets a code: it leads to updating their card, not into the app.
    const challengeId = randomUUID()
    if (access.kind === 'allowed' || access.kind === 'lapsed') {
      const code = await issueCode(admin, challengeId, email)
      if (!code) {
        return reply({ error: 'Too many codes have been sent to this email. Please try again later.' }, 429)
      }
      // Straight to the address, past the unsubscribe list: it was asked for.
      const { sent } = await sendEmail({ to: [email], ...renderLoginCodeEmail(code) })
      if (sent === 0) {
        reqLog.error('Sign-in code could not be emailed')
        return reply({ error: 'We couldn’t send your code. Please try again, or contact LinkUp Golf.' }, 502)
      }
    }

    cookieStore.set(CHALLENGE_COOKIE, challengeId, {
      httpOnly: true,
      secure: process.env.NODE_ENV === 'production',
      sameSite: 'lax',
      path: '/api/auth',
      maxAge: CODE_MINUTES * 60,
    })
    return reply({ codeSent: true })
  } catch (err) {
    reqLog.error('Unexpected error', { errorMessage: String(err) })
    return reply({ error: 'Something went wrong. Please try again.' }, 500)
  }
}
