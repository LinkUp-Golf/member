export const dynamic = 'force-dynamic'

// GET  /api/outreach  → { stage, period, icp }
//   The member's External Outreach: what the page shows (none / active /
//   renewal), the latest period and its invoice, and the ICP the form starts
//   from (their last one sent).
//
// POST /api/outreach  { action, ...icp }
//   discuss       logs the form and tells the admins; the page opens Greg's scheduler.
//   start         nothing running: logs, starts a period, issues the $500 invoice.
//   renew         the 30 days are up: renews on the last ICP sent.
//   renew_edited  the 30 days are up: renews on the ICP in the body.
//   end           ends the service (cancellable any time).
//
// Rules: src/lib/outreach/rules.ts; writes: src/lib/outreach/store.ts.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { NotificationTemplates } from '@/lib/push'
import { notifyAdmins } from '@/lib/notify'
import {
  EMPTY_ICP,
  describeIcp,
  icpIsEmpty,
  outreachStage,
  parseIcp,
  periodEndsAt,
} from '@/lib/outreach/rules'
import { endService, loadLastIcp, loadLatestPeriod, logRequest, startPeriod, type PeriodRow } from '@/lib/outreach/store'
import type { AuthContext } from '@/lib/auth/types'

function periodView(p: PeriodRow | null) {
  if (!p) return null
  return {
    status: p.status,
    started_at: p.started_at,
    ends_at: periodEndsAt(p).toISOString(),
    invoice_url: p.invoice_url,
    invoice_number: p.invoice_number,
  }
}

export const GET = withAuth(async (_req: NextRequest, ctx: AuthContext) => {
  const admin = createAdminClient()
  try {
    const [latest, icp] = await Promise.all([loadLatestPeriod(admin, ctx.memberId), loadLastIcp(admin, ctx.memberId)])
    return NextResponse.json({
      stage: outreachStage(latest, new Date()),
      period: periodView(latest),
      icp: icp ?? EMPTY_ICP,
    })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not load' }, { status: 500 })
  }
})

export const POST = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const action = body.action
  const admin = createAdminClient()

  try {
    const latest = await loadLatestPeriod(admin, ctx.memberId)
    const stage = outreachStage(latest, new Date())

    if (action === 'discuss') {
      const icp = parseIcp(body)
      const { name } = await logRequest(admin, ctx.memberId, 'discuss', icp)
      void notifyAdmins(
        NotificationTemplates.externalOutreachForAdmins(name, 'would like to discuss External Outreach', describeIcp(icp)),
      ).catch(() => {})
      return NextResponse.json({ ok: true })
    }

    if (action === 'end') {
      if (stage === 'none') return NextResponse.json({ error: 'External Outreach isn’t running.' }, { status: 409 })
      const { name } = await memberLabel(admin, ctx.memberId)
      await endService(admin, ctx.memberId, name)
      return NextResponse.json({ ok: true, stage: 'none' })
    }

    if (action === 'start' || action === 'renew_edited' || action === 'renew') {
      if (action === 'start' && stage !== 'none') {
        return NextResponse.json({ error: 'External Outreach is already running.' }, { status: 409 })
      }
      if (action !== 'start' && stage !== 'renewal') {
        return NextResponse.json({ error: 'Renewal opens when your 30 days are up.' }, { status: 409 })
      }
      const icp = action === 'renew' ? (await loadLastIcp(admin, ctx.memberId)) ?? EMPTY_ICP : parseIcp(body)
      if (icpIsEmpty(icp)) {
        return NextResponse.json(
          { error: 'Fill in at least one: industry, role, company size or years of experience.' },
          { status: 400 },
        )
      }
      const { id, name } = await logRequest(admin, ctx.memberId, action, icp)
      // The new period is the latest, so it's the one that counts from here;
      // the month it follows keeps its own invoice status.
      const period = await startPeriod(admin, ctx.memberId, id, name, icp, action !== 'start')
      return NextResponse.json({ ok: true, stage: 'active', period: periodView(period) })
    }

    return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Something went wrong' }, { status: 500 })
  }
})

async function memberLabel(admin: ReturnType<typeof createAdminClient>, memberId: string): Promise<{ name: string }> {
  const { data } = await admin.from('members').select('first_name, last_name, email').eq('id', memberId).maybeSingle()
  const name = `${data?.first_name ?? ''} ${data?.last_name ?? ''}`.trim()
  return { name: name || (data?.email as string) || 'A member' }
}
