export const dynamic = 'force-dynamic'

// GET  /api/admin/hosts/assessments
//   → { hosts: AssessedHost[] (due and continued), revoked: RevokedHost[] }
//   ?count=1 → { due } for the menu badge
// POST /api/admin/hosts/assessments
//   { action: 'continue' | 'revoke', host_id }
//   { action: 'billing_resumed', assessment_id }
//
// Admin → Hosts → Assessments (Greg, 2026-12-20). Rules in
// src/lib/hosts/assessment.ts, the work in assessment-store.ts. Admins only.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import type { AuthContext } from '@/lib/auth/types'
import { createAdminClient } from '@/lib/supabase-server'
import { validateUUID } from '@/lib/validation'
import { assessmentToday, continueHost, loadAssessments, loadRevoked, markBillingResumed, revokeHost } from '@/lib/hosts/assessment-store'
import { logger } from '@/lib/logger'

export const maxDuration = 60

const failed = (err: unknown) => {
  logger.error('Host assessments failed', { action: 'admin.host_assessments', errorMessage: err instanceof Error ? err.message : String(err) })
  return NextResponse.json({ error: 'Something went wrong. Please try again.' }, { status: 500 })
}

export const GET = withAdminAuth(async (req: NextRequest) => {
  const admin = createAdminClient()
  const today = assessmentToday()
  try {
    if (req.nextUrl.searchParams.get('count') === '1') {
      const hosts = await loadAssessments(admin, today)
      return NextResponse.json({ due: hosts.filter(h => h.state === 'due').length })
    }
    const [hosts, revoked] = await Promise.all([loadAssessments(admin, today), loadRevoked(admin, today)])
    return NextResponse.json({ hosts: hosts.filter(h => h.state !== 'fine'), revoked })
  } catch (err) {
    return failed(err)
  }
})

export const POST = withAdminAuth(async (req: NextRequest, ctx: AuthContext) => {
  const body = (await req.json().catch(() => ({}))) as { action?: unknown; host_id?: unknown; assessment_id?: unknown }
  const admin = createAdminClient()
  try {
    if (body.action === 'billing_resumed') {
      if (typeof body.assessment_id !== 'string' || !validateUUID(body.assessment_id, 'assessment_id').valid) {
        return NextResponse.json({ error: 'Missing assessment id' }, { status: 400 })
      }
      const done = await markBillingResumed(admin, body.assessment_id)
      return done ? NextResponse.json({ ok: true }) : NextResponse.json({ error: 'Not found' }, { status: 404 })
    }

    if (body.action !== 'continue' && body.action !== 'revoke') {
      return NextResponse.json({ error: 'Choose continue or revoke.' }, { status: 400 })
    }
    if (typeof body.host_id !== 'string' || !validateUUID(body.host_id, 'host_id').valid) {
      return NextResponse.json({ error: 'Missing host id' }, { status: 400 })
    }
    const result = body.action === 'continue'
      ? await continueHost(admin, body.host_id, ctx.memberId)
      : await revokeHost(admin, body.host_id, ctx.memberId)
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status })
    logger.info('Host assessed', { action: `host_assessment.${body.action}`, userId: ctx.userId, metadata: { host_id: body.host_id } })
    return NextResponse.json(result)
  } catch (err) {
    return failed(err)
  }
})
