export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store' // else Supabase reads are cached for a year (CLAUDE.md, gotcha 7)

// POST /api/join/[partner]  { first_name, last_name, email, phone, code }
//
// Public (middleware PUBLIC_ROUTES '/api/join'): the sign-up for a partner's
// free month, reached from /join/<partner> before anyone has an account. The
// code is the only credential. Rules: src/lib/partners/trial.ts; the steps:
// src/lib/partners/signup.ts. Limited to 10 tries per 15 minutes per IP, so
// codes and addresses can't be guessed at speed.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { rateLimit } from '@/lib/rateLimit'
import { partnerConfig, parseSignup, SIGNUP_MESSAGES } from '@/lib/partners/trial'
import { signUpForTrial } from '@/lib/partners/signup'

export async function POST(request: NextRequest, { params }: { params: { partner: string } }) {
  const partner = partnerConfig(params.partner)
  if (!partner) return NextResponse.json({ error: 'Not found' }, { status: 404 })

  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
  if (!rateLimit(`partner-trial:${ip}`, { windowMs: 15 * 60_000, max: 10 }).allowed) {
    return NextResponse.json({ error: 'Too many tries. Please wait a few minutes and try again.' }, { status: 429 })
  }

  const parsed = parseSignup(await request.json().catch(() => null))
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

  const result = await signUpForTrial(partner, parsed.value)
  if (result.ok) return NextResponse.json({ ok: true, last_day: result.lastDay })
  if ('refusal' in result) {
    return NextResponse.json({ error: SIGNUP_MESSAGES[result.refusal], code: result.refusal }, { status: 409 })
  }
  return NextResponse.json({ error: 'Something went wrong on our side. Please try again in a few minutes.' }, { status: 502 })
}
