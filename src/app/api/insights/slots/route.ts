export const dynamic = 'force-dynamic'

// PATCH /api/insights/slots — change a community's targets and balance limits.
// Admins only. Body:
//   { communityId, slots?: [{ id, target, watch }],
//     settings?: { decisionMakerMin, startupMax, enterpriseMax } }
// Targets move with reality (Greg, 2026-12-02): more CFOs than planned is a
// reason to raise that slot, not a problem.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import type { AuthContext } from '@/lib/auth/types'

const MAX_TARGET = 1000

const isPercent = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 100

export const PATCH = withAdminAuth(async (req: NextRequest, _ctx: AuthContext) => {
  const body = await req.json().catch(() => null)
  const communityId = typeof body?.communityId === 'string' ? body.communityId : null
  if (!communityId) return NextResponse.json({ error: 'communityId is required' }, { status: 400 })

  const admin = createAdminClient()

  const slots: unknown[] = Array.isArray(body?.slots) ? body.slots : []
  const updates: { id: string; target: number; watch: 'none' | 'strict' }[] = []
  for (const s of slots) {
    const row = s as { id?: unknown; target?: unknown; watch?: unknown }
    if (typeof row.id !== 'string' || !Number.isInteger(row.target) || (row.target as number) < 0 || (row.target as number) > MAX_TARGET
      || (row.watch !== 'none' && row.watch !== 'strict')) {
      return NextResponse.json({ error: 'Each target must be a whole number from 0' }, { status: 400 })
    }
    updates.push({ id: row.id, target: row.target as number, watch: row.watch })
  }

  for (const u of updates) {
    const { error } = await admin
      .from('community_slots')
      .update({ target: u.target, watch: u.watch })
      .eq('id', u.id)
      .eq('community_id', communityId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const s = body?.settings
  if (s) {
    if (!isPercent(s.decisionMakerMin) || !isPercent(s.startupMax) || !isPercent(s.enterpriseMax)) {
      return NextResponse.json({ error: 'Percentages must be whole numbers from 0 to 100' }, { status: 400 })
    }
    const { error } = await admin
      .from('communities')
      .update({
        mix_decision_maker_min: s.decisionMakerMin,
        mix_startup_max: s.startupMax,
        mix_enterprise_max: s.enterpriseMax,
      })
      .eq('id', communityId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  }

  return NextResponse.json({ ok: true })
})
