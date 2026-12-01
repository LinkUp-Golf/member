export const dynamic = 'force-dynamic'

// GET /api/host/overview — the caller's host dashboard: their calendar events
// in numbers and their credit summary (earned / redeemed / balance).

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withHostAuth, type HostAuthContext } from '@/lib/auth/with-host-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { loadCreditSummary } from '@/lib/credits'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { hostEventCounts } from '@/lib/events/host-counts'

export const GET = withHostAuth(async (_req: NextRequest, ctx: HostAuthContext) => {
  const admin = createAdminClient()
  const [{ data: events, error }, credits] = await Promise.all([
    admin.from('events').select('event_date, status, confirmed_with_course').eq('host_member_id', ctx.memberId),
    loadCreditSummary(admin, ctx.memberId),
  ])
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ host: ctx.host, events: hostEventCounts(events ?? [], todayAtVenue(AVIARA_TIMEZONE)), credits })
})
