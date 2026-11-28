export const dynamic = 'force-dynamic'

// PATCH /api/admin/communities/[id] — appoint a community's Captain and its
// Captain venue. Admins only. Body: { captain_member_id?, captain_venue_id? },
// each a uuid or null to clear it.
//
// The Captain venue must belong to the community: it's the venue whose events
// the Captain runs (and, for Aviara, the 30-day unconfirmed warning).

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { validateUUID } from '@/lib/validation'
import type { AuthContext } from '@/lib/auth/types'

function idFrom(req: NextRequest): string {
  return req.nextUrl.pathname.split('/').filter(Boolean).pop() ?? ''
}

export const PATCH = withAdminAuth(async (req: NextRequest, _ctx: AuthContext) => {
  const id = idFrom(req)
  if (!validateUUID(id, 'id').valid) return NextResponse.json({ error: 'Unknown community' }, { status: 400 })

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const updates: Record<string, string | null> = {}
  for (const key of ['captain_member_id', 'captain_venue_id'] as const) {
    if (!(key in body)) continue
    const value = body[key]
    if (value === null || value === '') updates[key] = null
    else if (typeof value === 'string' && validateUUID(value, key).valid) updates[key] = value
    else return NextResponse.json({ error: 'Pick from the list' }, { status: 400 })
  }
  if (Object.keys(updates).length === 0) return NextResponse.json({ error: 'Nothing to change' }, { status: 400 })

  const admin = createAdminClient()

  if (updates.captain_member_id) {
    const { data } = await admin.from('members').select('id').eq('id', updates.captain_member_id).maybeSingle()
    if (!data) return NextResponse.json({ error: 'That member no longer exists' }, { status: 400 })
  }
  if (updates.captain_venue_id) {
    const { data } = await admin.from('courses').select('community_id').eq('id', updates.captain_venue_id).maybeSingle()
    if (!data) return NextResponse.json({ error: 'That venue no longer exists' }, { status: 400 })
    if (data.community_id !== id) {
      return NextResponse.json({ error: 'The Captain venue must be one of this community’s venues' }, { status: 400 })
    }
  }

  const { data, error } = await admin
    .from('communities')
    .update(updates)
    .eq('id', id)
    .select('id, name, slug, timezone, membership_tag, captain_member_id, captain_venue_id, active')
    .maybeSingle()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!data) return NextResponse.json({ error: 'Unknown community' }, { status: 404 })
  return NextResponse.json({ community: data })
})
