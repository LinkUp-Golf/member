export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store' // else Supabase reads are cached for a year (CLAUDE.md, gotcha 7)

// GET /api/cron/external-outreach-renewals
// Daily at 17:00 UTC, 9 or 10 AM in San Diego (vercel.json; public in
// middleware, checks CRON_SECRET).
//
// Thirty days after a member starts or renews External Outreach, emails them
// (push too) to end the service, renew it as is, or renew with edits to the
// ICP or outreach message; the choice is made on /more/external-outreach.
// Once per period: claimed on renewal_email_sent_at before sending.
// `?dry=1` reports without sending; `?now=<ISO>` runs as of another moment.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { NotificationTemplates } from '@/lib/push'
import { notifyMember } from '@/lib/notify'
import { latestPeriod, renewalEmailDue } from '@/lib/outreach/rules'
import { loadPeriods, type PeriodRow } from '@/lib/outreach/store'
import { logger } from '@/lib/logger'

export async function GET(request: NextRequest) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  }
  const dry = request.nextUrl.searchParams.get('dry') === '1'
  const nowParam = request.nextUrl.searchParams.get('now')
  const now = nowParam && !Number.isNaN(Date.parse(nowParam)) ? new Date(nowParam) : new Date()
  const admin = createAdminClient()
  const log = logger.child({ action: 'cron.external_outreach_renewals' })

  let periods: PeriodRow[]
  try {
    periods = await loadPeriods(admin)
  } catch (err) {
    log.error('Periods unreadable', { errorMessage: (err as Error).message })
    return NextResponse.json({ error: (err as Error).message }, { status: 500 })
  }

  // Only each member's latest period counts: a renewal resets the clock.
  const byMember = new Map<string, PeriodRow[]>()
  for (const p of periods) byMember.set(p.member_id, [...(byMember.get(p.member_id) ?? []), p])

  const due: string[] = []
  for (const [memberId, list] of Array.from(byMember)) {
    const latest = latestPeriod(list)
    if (!latest || !renewalEmailDue(latest, now)) continue
    due.push(memberId)
    if (dry) continue

    const { data: claimed } = await admin
      .from('external_outreach_periods')
      .update({ renewal_email_sent_at: now.toISOString() })
      .eq('id', latest.id)
      .is('renewal_email_sent_at', null)
      .select('id')
    if (!claimed?.length) continue

    const { data: member } = await admin.from('members').select('first_name').eq('id', memberId).maybeSingle()
    await notifyMember(memberId, NotificationTemplates.externalOutreachRenewal((member?.first_name as string) ?? '')).catch(err => {
      log.warn('Renewal notice failed', { metadata: { member_id: memberId, error: (err as Error).message } })
    })
  }

  return NextResponse.json({ dry, now: now.toISOString(), sent: due.length, members: due })
}
