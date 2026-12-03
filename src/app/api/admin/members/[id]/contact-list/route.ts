export const dynamic = 'force-dynamic'

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import type { AuthContext } from '@/lib/auth/types'

// PATCH /api/admin/members/[id]/contact-list
// Body: { excluded: boolean }
// Leaves a member off the day-after contact list, or puts them back (Greg,
// 2026-12-02). Excluded: not listed, and not sent it. Admin → Members.
export const PATCH = withAuth(
  async (req: NextRequest, ctx: AuthContext, routeCtx?: { params: Record<string, string> }) => {
    const memberId = routeCtx?.params?.['id']
    if (!memberId) return NextResponse.json({ error: 'Missing id' }, { status: 400 })

    const body = (await req.json().catch(() => null)) as { excluded?: unknown } | null
    if (typeof body?.excluded !== 'boolean') {
      return NextResponse.json({ error: 'excluded must be true or false' }, { status: 400 })
    }

    const admin = createAdminClient()
    const { error } = await admin.from('members').update({ contact_list_excluded: body.excluded }).eq('id', memberId)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })

    try {
      await admin.from('admin_audit_log').insert({
        admin_id: ctx.userId,
        action: body.excluded ? 'members.contact_list.exclude' : 'members.contact_list.include',
        target_type: 'member',
        target_id: memberId,
        payload: { excluded: body.excluded },
      })
    } catch { /* audit log table may not exist */ }

    return NextResponse.json({ ok: true, contact_list_excluded: body.excluded })
  },
  { requireAdmin: true, skipGHLCheck: true },
)
