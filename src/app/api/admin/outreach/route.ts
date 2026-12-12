export const dynamic = 'force-dynamic'

// GET /api/admin/outreach             → { requests, periods }
// GET /api/admin/outreach?format=csv  → the log as a CSV
//   Admin → Curated Introductions → External Outreach: every form a member
//   sent (Discuss, Start, renewals) and every month started, with its invoice.
// Admins only. Rules: src/lib/outreach/rules.ts.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { outreachStage, periodEndsAt, requestsCsv } from '@/lib/outreach/rules'
import { loadPeriods, loadRequests } from '@/lib/outreach/store'
import type { AuthContext } from '@/lib/auth/types'

export const GET = withAdminAuth(async (req: NextRequest, _ctx: AuthContext) => {
  const admin = createAdminClient()
  try {
    const requests = await loadRequests(admin)

    if (req.nextUrl.searchParams.get('format') === 'csv') {
      const day = todayAtVenue(AVIARA_TIMEZONE)
      return new NextResponse(`﻿${requestsCsv(requests)}`, {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="external-outreach-log-${day}.csv"`,
          'Cache-Control': 'no-store',
        },
      })
    }

    const periods = await loadPeriods(admin)
    const ids = Array.from(new Set(periods.map(p => p.member_id)))
    const { data: members } = ids.length
      ? await admin.from('members').select('id, first_name, last_name, email').in('id', ids)
      : { data: [] as { id: string; first_name: string | null; last_name: string | null; email: string | null }[] }
    const names = new Map((members ?? []).map(m => [m.id as string, `${m.first_name ?? ''} ${m.last_name ?? ''}`.trim() || (m.email ?? '')]))

    // Each member's stage is their newest period's; older ones are history.
    const seen = new Set<string>()
    const now = new Date()
    return NextResponse.json({
      requests,
      periods: periods.map(p => {
        const latest = !seen.has(p.member_id)
        seen.add(p.member_id)
        return {
          id: p.id,
          member_name: names.get(p.member_id) ?? '',
          status: p.status,
          started_at: p.started_at,
          ends_at: periodEndsAt(p).toISOString(),
          invoice_url: p.invoice_url,
          invoice_number: p.invoice_number,
          renewal_email_sent_at: p.renewal_email_sent_at,
          stage: latest ? outreachStage(p, now) : 'history',
        }
      }),
    })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not load' }, { status: 500 })
  }
})
