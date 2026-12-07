export const dynamic = 'force-dynamic'

// GET /api/admin/courses/[id]/hosts → { hosts: [{ id, name }] }
//
// The active hosts approved at this venue: who the venue form offers as its
// lead host (courses.lead_host_member_id, 20261206000001). Admins only.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { validateUUID } from '@/lib/validation'
import { hostOptionsByVenue } from '@/lib/events/manage'

export const GET = withAdminAuth(async (req: NextRequest) => {
  const id = req.nextUrl.pathname.split('/').filter(Boolean).slice(-2)[0] ?? ''
  if (!validateUUID(id, 'id').valid) return NextResponse.json({ error: 'Unknown venue' }, { status: 400 })
  const admin = createAdminClient()
  const options = await hostOptionsByVenue(admin, [{ id, name: '', community_id: null, timezone: null, max_players_per_day: 0 }])
  return NextResponse.json({ hosts: options[id] ?? [] })
})
