// GET /api/insights/revenue — membership revenue: the forecast, what came in,
// the days members are charged, and who isn't paying (Greg, 2026-12-23).
// Admins only: it names members and what they pay. Read live from Stripe.

import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { loadRevenueReport } from '@/lib/revenue/load'
import { revenueEnabled } from '@/lib/revenue/stripe'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export const GET = withAdminAuth(async () => {
  if (!revenueEnabled()) {
    return NextResponse.json({ error: 'Stripe isn\'t connected here. Add STRIPE_REPORTING_KEY in Vercel.' }, { status: 503 })
  }
  try {
    return NextResponse.json(await loadRevenueReport(createAdminClient()))
  } catch (e) {
    logger.error('Revenue report failed', { action: 'revenue.report_failed', errorMessage: String(e) })
    const denied = (e as { type?: string })?.type
    return NextResponse.json({
      error: denied === 'StripePermissionError' || denied === 'StripeAuthenticationError'
        ? 'The Stripe key can\'t read this. It needs read access to Customers, Subscriptions, Invoices, Charges and Refunds.'
        : 'Could not read the revenue figures. Try again in a minute.',
    }, { status: 502 })
  }
})
