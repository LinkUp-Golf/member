export const dynamic = 'force-dynamic'

// An introduction a host suggested. Owner only.
// PATCH  /api/admin/member-notes/introductions/[id] { status: open | done | dropped }
// DELETE /api/admin/member-notes/introductions/[id]

import { NextResponse } from 'next/server'
import { withOwnerAuth } from '@/lib/auth/with-owner'
import { createAdminClient } from '@/lib/supabase-server'

export const PATCH = withOwnerAuth(async (req, _ctx, routeCtx) => {
  const input = (await req.json().catch(() => null)) as { status?: unknown } | null
  if (input?.status !== 'open' && input?.status !== 'done' && input?.status !== 'dropped') {
    return NextResponse.json({ error: 'Invalid status' }, { status: 400 })
  }
  const { error } = await createAdminClient()
    .from('member_introductions')
    .update({ status: input.status })
    .eq('id', routeCtx?.params?.['id'] ?? '')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
})

export const DELETE = withOwnerAuth(async (_req, _ctx, routeCtx) => {
  const { error } = await createAdminClient().from('member_introductions').delete().eq('id', routeCtx?.params?.['id'] ?? '')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
})
