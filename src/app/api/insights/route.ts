export const dynamic = 'force-dynamic'

// GET /api/insights?communityId= — the Community Mix widget for one community
// (the first active one when none is named).
//
// Admins and dashboard viewers (dashboard_viewers). A viewer may have no golf
// membership at all, hence allowGuests; the dashboard check below is the gate.
// Member names and the classifying list go to admins only: a viewer sees the
// totals.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import type { AuthContext } from '@/lib/auth/types'
import { canViewInsights, loadCommunities, loadCommunityMix } from '@/lib/insights/server'
import { LEVELS, STAGES } from '@/lib/insights/mix'

export const GET = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const admin = createAdminClient()
  if (!(await canViewInsights(admin, ctx))) {
    return NextResponse.json({ error: 'Not allowed' }, { status: 403 })
  }

  try {
    const communities = await loadCommunities(admin)
    const wanted = req.nextUrl.searchParams.get('communityId')
    const community = communities.find(c => c.id === wanted) ?? communities[0]
    if (!community) {
      return NextResponse.json({ communities: [], community: null, mix: null, isAdmin: ctx.isAdmin })
    }

    const { slots, members, mix } = await loadCommunityMix(admin, community)
    return NextResponse.json({
      isAdmin: ctx.isAdmin,
      communities: communities.map(c => ({ id: c.id, name: c.name })),
      community: {
        id: community.id,
        name: community.name,
        decisionMakerMin: community.mix_decision_maker_min,
        startupMax: community.mix_startup_max,
        enterpriseMax: community.mix_enterprise_max,
      },
      mix,
      levels: LEVELS,
      stages: STAGES,
      ...(ctx.isAdmin ? { slots, members } : {}),
    })
  } catch (e) {
    return NextResponse.json({ error: e instanceof Error ? e.message : 'Could not load the dashboard' }, { status: 500 })
  }
}, { allowGuests: true })
