export const dynamic = 'force-dynamic'

// A host's reply as they wrote it. Owner only.
// PATCH  /api/admin/member-notes/replies/[id]   nothing left to place: done
// DELETE /api/admin/member-notes/replies/[id]   removes the original; its notes stay

import { NextResponse } from 'next/server'
import { withOwnerAuth } from '@/lib/auth/with-owner'
import { createAdminClient } from '@/lib/supabase-server'

export const PATCH = withOwnerAuth(async (_req, _ctx, routeCtx) => {
  const { error } = await createAdminClient()
    .from('host_note_replies')
    .update({ status: 'sorted', unsorted: [] })
    .eq('id', routeCtx?.params?.['id'] ?? '')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
})

export const DELETE = withOwnerAuth(async (_req, _ctx, routeCtx) => {
  const { error } = await createAdminClient().from('host_note_replies').delete().eq('id', routeCtx?.params?.['id'] ?? '')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
})
