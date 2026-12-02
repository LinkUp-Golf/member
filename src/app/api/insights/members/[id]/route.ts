export const dynamic = 'force-dynamic'

// PUT /api/insights/members/[id] — classify one member for a community's mix.
// Admins only. Body: { communityId, slotIds: string[], level, stage }.
// slotIds replaces the member's slots in that community (a member may fill
// more than one: Greg, 2026-12-02). level and stage may be null.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import type { AuthContext } from '@/lib/auth/types'
import { isLevel, isStage } from '@/lib/insights/mix'

export const PUT = withAuth(async (req: NextRequest, ctx: AuthContext, routeCtx) => {
  const memberId = routeCtx?.params?.id
  const body = await req.json().catch(() => null)
  const communityId = typeof body?.communityId === 'string' ? body.communityId : null
  const slotIds: unknown = body?.slotIds
  const level = body?.level ?? null
  const stage = body?.stage ?? null

  if (!memberId || !communityId || !Array.isArray(slotIds) || !slotIds.every(s => typeof s === 'string')) {
    return NextResponse.json({ error: 'communityId and slotIds are required' }, { status: 400 })
  }
  if (level !== null && !isLevel(level)) return NextResponse.json({ error: 'Unknown level' }, { status: 400 })
  if (stage !== null && !isStage(stage)) return NextResponse.json({ error: 'Unknown company stage' }, { status: 400 })

  const admin = createAdminClient()

  const [{ data: member }, { data: communitySlots, error: slotsError }] = await Promise.all([
    admin.from('members').select('id').eq('id', memberId).maybeSingle(),
    admin.from('community_slots').select('id').eq('community_id', communityId),
  ])
  if (slotsError) return NextResponse.json({ error: slotsError.message }, { status: 500 })
  if (!member) return NextResponse.json({ error: 'Member not found' }, { status: 404 })

  const allowed = new Set((communitySlots ?? []).map(s => s.id as string))
  const chosen = Array.from(new Set(slotIds as string[]))
  if (chosen.some(id => !allowed.has(id))) {
    return NextResponse.json({ error: 'A slot is not in this community' }, { status: 400 })
  }

  // The member's slots in this community, replaced; other communities' kept.
  if (allowed.size > 0) {
    const { error } = await admin
      .from('member_mix_slots')
      .delete()
      .eq('member_id', memberId)
      .in('slot_id', Array.from(allowed))
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  }
  if (chosen.length > 0) {
    const { error } = await admin
      .from('member_mix_slots')
      .insert(chosen.map(slot_id => ({ member_id: memberId, slot_id })))
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const { error: profileError } = await admin
    .from('member_mix_profiles')
    .upsert({
      member_id: memberId,
      level,
      company_stage: stage,
      classified_by: ctx.memberId,
      classified_at: new Date().toISOString(),
    })
  if (profileError) return NextResponse.json({ error: profileError.message }, { status: 500 })

  return NextResponse.json({ ok: true })
}, { requireAdmin: true })
