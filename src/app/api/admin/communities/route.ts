export const dynamic = 'force-dynamic'

// GET  /api/admin/communities → { communities, venues }
//   Every community and every venue (with the community it's in), for Admin →
//   Communities. Admins only.
// POST /api/admin/communities { name, membership_tag?, timezone? }
//   Adds a community (Riverside and Orange County are next, Greg 2026-12-05).
//
// There is no Captain since the host model (2026-12-06): the
// communities.captain_* columns are kept, unread, for a revert (git tag
// captain-model).

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { communityInput } from '@/lib/communities/admin'
import type { AuthContext } from '@/lib/auth/types'

const COLUMNS = 'id, name, slug, timezone, membership_tag, active'

export const GET = withAdminAuth(async (_req: NextRequest, _ctx: AuthContext) => {
  const admin = createAdminClient()
  const [communities, venues] = await Promise.all([
    admin.from('communities').select(COLUMNS).order('name'),
    admin.from('courses').select('id, name, community_id').order('name'),
  ])
  const error = communities.error ?? venues.error
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ communities: communities.data ?? [], venues: venues.data ?? [] })
})

export const POST = withAdminAuth(async (req: NextRequest, _ctx: AuthContext) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const parsed = communityInput(body, true)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const { data, error } = await createAdminClient().from('communities').insert(parsed.value).select(COLUMNS).single()
  if (error) {
    const taken = error.code === '23505'
    return NextResponse.json({ error: taken ? 'There’s already a community by that name.' : error.message }, { status: taken ? 409 : 500 })
  }
  return NextResponse.json({ community: data }, { status: 201 })
})
