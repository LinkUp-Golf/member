// PUT /api/insights/revenue/decisions/[memberId] — what an admin decided about
// a member with no subscription. Body: { decision: 'free' | 'pays_elsewhere' |
// 'follow_up' | null }; null clears it. Changes nothing in Stripe or GHL.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import type { AuthContext } from '@/lib/auth/types'
import { createAdminClient } from '@/lib/supabase-server'
import { isDecision } from '@/lib/revenue/rules'
import { validateUUID } from '@/lib/validation'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'

export const PUT = withAdminAuth(async (req: NextRequest, ctx: AuthContext, routeCtx) => {
  const memberId = routeCtx?.params?.memberId ?? ''
  const body = await req.json().catch(() => null)
  const decision = body?.decision
  if (!validateUUID(memberId, 'Member').valid || (decision !== null && !isDecision(decision))) {
    return NextResponse.json({ error: 'Unknown decision' }, { status: 400 })
  }
  const table = createAdminClient().from('membership_billing_decisions')
  const { error } = decision === null
    ? await table.delete().eq('member_id', memberId)
    : await table.upsert({ member_id: memberId, decision, decided_by: ctx.memberId, decided_at: new Date().toISOString() })
  if (error) {
    logger.error('Billing decision not saved', { action: 'revenue.decision_failed', errorMessage: error.message })
    return NextResponse.json({ error: 'Could not save that' }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
})
