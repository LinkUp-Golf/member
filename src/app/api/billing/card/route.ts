export const dynamic = 'force-dynamic'

// GET  /api/billing/card — the member's own membership payment, for /more/payments.
// POST /api/billing/card — Stripe's page for a new card ({ url }).
// Open to guests: a failed payment can take the membership tag off.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { loadBilling, startForMember } from '@/lib/billing/card'
import { logger } from '@/lib/logger'
import type { AuthContext } from '@/lib/auth/types'

const failed = (ctx: AuthContext, step: string, err: unknown, error: string) => {
  logger.error('Membership card failed', {
    action: `billing.${step}_failed`, userId: ctx.userId, metadata: { error: (err as Error).message },
  })
  return NextResponse.json({ error }, { status: 502 })
}

export const GET = withAuth(async (_req: NextRequest, ctx: AuthContext) => {
  try {
    return NextResponse.json({ billing: await loadBilling(ctx.memberId) })
  } catch (err) {
    return failed(ctx, 'load', err, 'We couldn’t load your membership payment.')
  }
}, { allowGuests: true })

export const POST = withAuth(async (_req: NextRequest, ctx: AuthContext) => {
  try {
    const url = await startForMember(ctx.memberId)
    if (!url) return NextResponse.json({ error: 'There’s no membership payment to change.' }, { status: 409 })
    return NextResponse.json({ url })
  } catch (err) {
    return failed(ctx, 'start', err, 'We couldn’t open the card page. Try again.')
  }
}, { allowGuests: true })
