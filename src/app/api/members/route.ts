export const dynamic = 'force-dynamic'

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { getCache, withCache } from '@/lib/cache'
import {
  COURSE_MEMBERS_NS,
  COURSE_MEMBERS_TTL_MS,
  courseMembersKey,
} from '@/lib/cache/keys'
import type { AuthContext } from '@/lib/auth/types'
import { listedInDirectory } from '@/lib/members/directory'

// GET /api/members
// ?limit=n         — max results (default: all)
// ?exclude_self=true — exclude the authenticated user
// ?order=created_at — order by field (default: first_name)
//
// Cache strategy: per-course + variant, 15-min TTL.
// All active members of a course see the same list: those carrying the
// community's membership tag (@/lib/members/directory). The cache key encodes
// the query variant (orderBy + limit) but NOT the user's own ID — instead
// we filter `exclude_self` post-cache on the calling client, or accept that
// the cached list includes the caller (the home page already does this correctly
// because it uses ?exclude_self=true, which creates its own cache key variant).
//
// Safety: excludeSelf is part of the cache key so user A's "exclude self" list
// never contaminates user B's cached response.
export const GET = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  if (!ctx.homeCourseId) {
    return NextResponse.json({ error: 'Member not found' }, { status: 404 })
  }
  const courseId = ctx.homeCourseId

  const { searchParams } = req.nextUrl
  const limit      = parseInt(searchParams.get('limit') ?? '0', 10)
  const excludeSelf = searchParams.get('exclude_self') === 'true'
  const orderBy    = searchParams.get('order') === 'created_at' ? 'created_at' : 'first_name'

  const cacheKey = courseMembersKey(
    courseId,
    `${orderBy}:excl${excludeSelf ? '1' : '0'}`,
    limit
  )
  const cache = getCache(COURSE_MEMBERS_NS)

  const data = await withCache(
    cache,
    cacheKey,
    async () => {
      const admin = createAdminClient()

      // The community's membership tag decides who is listed
      // (@/lib/members/directory). Unreadable or unset falls back to any
      // membership tag, which still leaves guests out.
      const { data: course } = await admin
        .from('courses')
        // Named: communities also points at courses through captain_venue_id (kept for the Captain model).
        .select('community:communities!courses_community_id_fkey(membership_tag)')
        .eq('id', courseId)
        .maybeSingle()
      type CommunityTag = { membership_tag: string | null }
      const community = (course as { community?: CommunityTag | CommunityTag[] | null } | null)?.community
      const communityTag = (Array.isArray(community) ? community[0] : community)?.membership_tag ?? null

      let query = admin
        .from('members')
        .select('*, profile:member_profiles(*), home_course:courses!members_home_course_id_fkey(*)')
        .eq('home_course_id', courseId)
        .eq('membership_status', 'active')
        .order(orderBy, { ascending: orderBy === 'first_name' })

      if (excludeSelf) query = query.neq('id', ctx.userId)

      const { data, error } = await query
      if (error) throw new Error(error.message)
      // Filtered here rather than in the query (tags match ignoring case), so
      // the limit comes after it: a limit of 6 is six listed members, not six
      // rows of which some are guests. Nameless members are left out too.
      const listed = (data ?? []).filter(m => listedInDirectory(m, communityTag))
      return limit > 0 ? listed.slice(0, limit) : listed
    },
    COURSE_MEMBERS_TTL_MS
  )

  return NextResponse.json(data)
})

