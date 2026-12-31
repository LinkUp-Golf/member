export const dynamic = 'force-dynamic'

// DELETE /api/admin/member-notes/[id]   removes one note for good. Owner only.

import { NextResponse } from 'next/server'
import { withOwnerAuth } from '@/lib/auth/with-owner'
import { createAdminClient } from '@/lib/supabase-server'

export const DELETE = withOwnerAuth(async (_req, _ctx, routeCtx) => {
  const { error } = await createAdminClient().from('member_notes').delete().eq('id', routeCtx?.params?.['id'] ?? '')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
})
