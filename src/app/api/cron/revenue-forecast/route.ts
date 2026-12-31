// GET /api/cron/revenue-forecast
// Monthly (vercel.json: "0 16 1 * *", 8 AM Pacific on the 1st).
//
// Keeps the month's membership forecast (membership_revenue_forecasts), so
// Insights → Revenue can set what came in beside what was expected. Once per
// month: a second run leaves the first figure alone. A test Stripe key keeps
// nothing. Checks CRON_SECRET itself (public in the middleware).

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { loadRevenueReport } from '@/lib/revenue/load'
import { isLiveKey } from '@/lib/revenue/stripe'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store' // else Supabase reads are cached for a year (CLAUDE.md, gotcha 7)
export const maxDuration = 60

export async function GET(request: NextRequest) {
  if (!process.env.CRON_SECRET || request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  }
  if (!isLiveKey()) return NextResponse.json({ skipped: 'No live Stripe key' })

  try {
    const admin = createAdminClient()
    const report = await loadRevenueReport(admin)
    const thisMonth = report.forecast[0]
    if (!thisMonth) throw new Error('No forecast')
    const { month, total } = thisMonth
    const { error } = await admin.from('membership_revenue_forecasts').upsert(
      { month: `${month}-01`, expected_cents: total, paying_members: report.paying },
      { onConflict: 'month', ignoreDuplicates: true },
    )
    if (error) throw new Error(error.message)
    logger.info('Revenue forecast kept', { action: 'revenue.forecast_kept', metadata: { month, total, paying: report.paying } })
    return NextResponse.json({ month, expectedCents: total, paying: report.paying })
  } catch (e) {
    logger.error('Revenue forecast not kept', { action: 'revenue.forecast_failed', errorMessage: String(e) })
    return NextResponse.json({ error: 'Could not keep the forecast' }, { status: 500 })
  }
}
