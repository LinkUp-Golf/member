export const dynamic = 'force-dynamic'

// GET /api/communities → { communities: [{ id, name, slug }], home }
//
// The active communities, for the community filter (useCommunity,
// src/components/communities/CommunityFilter.tsx), and the member's own:
// their home course's community, else the community whose membership tag they
// carry, else the first. Name and slug only. Any signed-in member.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { homeCommunity } from '@/lib/communities/home'
import type { AuthContext } from '@/lib/auth/types'

export const GET = withAuth(async (_req: NextRequest, ctx: AuthContext) => {
  const admin = createAdminClient()
  const { data, error } = await admin
    .from('communities')
    .select('id, name, slug, membership_tag')
    .eq('active', true)
    .order('name')

  // A missing table (not migrated yet) reads as no communities: the filter
  // simply doesn't show.
  if (error) return NextResponse.json({ communities: [], home: null })
  const list = data ?? []

  const [{ data: course }, { data: member }] = await Promise.all([
    ctx.homeCourseId
      ? admin.from('courses').select('community_id').eq('id', ctx.homeCourseId).maybeSingle()
      : Promise.resolve({ data: null }),
    admin.from('members').select('ghl_tags').eq('id', ctx.memberId).maybeSingle(),
  ])

  return NextResponse.json({
    communities: list.map(({ id, name, slug }) => ({ id, name, slug })),
    home: homeCommunity(list, (course?.community_id as string | null) ?? null, (member?.ghl_tags as string[] | null) ?? []),
  })
})
