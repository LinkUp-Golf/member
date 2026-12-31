export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store' // else Supabase reads are cached for a year (CLAUDE.md, gotcha 7)
export const maxDuration = 60

// POST /api/update-card
//   { token }       from a failed-payment email: Stripe's page for a new card ({ url })
//   { session_id }  back from that page: applies the card ({ result, payUrl })
//
// Public (middleware PUBLIC_ROUTES): someone whose payment failed may not be
// able to sign in. The signed token, or Stripe's own session id, is the
// credential, and neither does more than add a card to one subscription.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { rateLimit } from '@/lib/rateLimit'
import { finishCardUpdate, startForSubscription } from '@/lib/billing/card'
import { readCardLink } from '@/lib/billing/link'
import { logger } from '@/lib/logger'

export async function POST(request: NextRequest) {
  const ip = request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() || 'unknown'
  if (!rateLimit(`update-card:${ip}`, { windowMs: 15 * 60_000, max: 20 }).allowed) {
    return NextResponse.json({ error: 'Too many tries. Please wait a few minutes and try again.' }, { status: 429 })
  }
  const body = (await request.json().catch(() => null)) as { token?: unknown; session_id?: unknown } | null

  try {
    if (typeof body?.session_id === 'string' && /^cs_\w+$/.test(body.session_id)) {
      const finished = await finishCardUpdate(body.session_id)
      if (finished) return NextResponse.json(finished)
      return NextResponse.json({ error: 'No new card was saved.' }, { status: 409 })
    }
    const subscriptionId = readCardLink(body?.token)
    if (!subscriptionId) {
      return NextResponse.json({ error: 'This link has expired. Sign in to the app and open More → Payments.' }, { status: 400 })
    }
    const url = await startForSubscription(subscriptionId, body?.token as string)
    if (!url) return NextResponse.json({ error: 'This membership has ended, so its card can’t be changed.', ended: true }, { status: 409 })
    return NextResponse.json({ url })
  } catch (err) {
    logger.error('Update card failed', { action: 'billing.public_failed', metadata: { error: (err as Error).message } })
    return NextResponse.json({ error: 'Something went wrong on our side. Please try again in a few minutes.' }, { status: 502 })
  }
}
