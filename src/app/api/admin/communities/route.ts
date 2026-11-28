export const dynamic = 'force-dynamic'

// GET /api/admin/communities — every community with its Captain and Captain
// venue, plus what the Communities screen needs to pick them: the active
// members and the venues. Admins only: appointing a Captain is an admin's call
// (Greg, 2026-11-28: assigned in the app rather than by a GHL tag).

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import type { AuthContext } from '@/lib/auth/types'

export const GET = withAdminAuth(async (_req: NextRequest, _ctx: AuthContext) => {
  const admin = createAdminClient()
  const [communities, members, venues] = await Promise.all([
    admin.from('communities').select('id, name, slug, timezone, membership_tag, captain_member_id, captain_venue_id, active').order('name'),
    admin.from('members').select('id, first_name, last_name, email').eq('membership_status', 'active').order('first_name'),
    admin.from('courses').select('id, name, community_id').order('name'),
  ])

  const error = communities.error ?? members.error ?? venues.error
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  return NextResponse.json({
    communities: communities.data ?? [],
    members: members.data ?? [],
    venues: venues.data ?? [],
  })
})
