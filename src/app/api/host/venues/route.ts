export const dynamic = 'force-dynamic'

// GET /api/host/venues
//   → { venues: [{ id, name, city, club_rules }] }
//   The venues the caller is an approved host at (in their own community, as
//   loadActor decides), by name.
// PUT /api/host/venues   { course_id, club_rules }
//   Sets that venue's club rules (Greg, 2026-12-14): free text members see on
//   the calendar before joining. Blank clears them. Any approved host at the
//   venue may change them, and an admin can on Admin → Courses.
//
// Hosts only (withHostAuth). Rules: src/lib/venues/club-rules.ts; stored in
// courses.booking_rules.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withHostAuth } from '@/lib/auth/with-host-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { validateUUID } from '@/lib/validation'
import { loadActor } from '@/lib/communities/actor'
import { parseClubRules } from '@/lib/venues/club-rules'
import { logger } from '@/lib/logger'

type VenueRow = { id: string; name: string; city: string | null; booking_rules: string | null }

/** The caller's own venues: not every venue, even for an admin who also hosts. */
async function myVenueIds(admin: ReturnType<typeof createAdminClient>, memberId: string): Promise<string[]> {
  const actor = await loadActor(admin, memberId, false)
  return [...actor.hostVenueIds]
}

export const GET = withHostAuth(async (_req: NextRequest, ctx) => {
  const admin = createAdminClient()
  const ids = await myVenueIds(admin, ctx.memberId)
  if (!ids.length) return NextResponse.json({ venues: [] })
  const { data, error } = await admin
    .from('courses')
    .select('id, name, city, booking_rules')
    .in('id', ids)
    .order('name')
  if (error) return NextResponse.json({ error: 'Could not load your venues' }, { status: 500 })
  return NextResponse.json({
    venues: ((data ?? []) as VenueRow[]).map(v => ({ id: v.id, name: v.name, city: v.city, club_rules: v.booking_rules })),
  })
})

export const PUT = withHostAuth(async (req: NextRequest, ctx) => {
  const body = (await req.json().catch(() => ({}))) as { course_id?: unknown; club_rules?: unknown }
  const courseId = typeof body.course_id === 'string' ? body.course_id : ''
  if (!validateUUID(courseId, 'course_id').valid) {
    return NextResponse.json({ error: 'Pick a venue' }, { status: 400 })
  }
  const parsed = parseClubRules(body.club_rules)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

  const admin = createAdminClient()
  const ids = await myVenueIds(admin, ctx.memberId)
  if (!ids.includes(courseId)) {
    return NextResponse.json({ error: 'You aren’t a host at that venue' }, { status: 403 })
  }

  const { error } = await admin.from('courses').update({ booking_rules: parsed.value }).eq('id', courseId)
  if (error) {
    logger.error('host venues: failed to save club rules', {
      action: 'host.venues.club_rules',
      metadata: { course_id: courseId, member_id: ctx.memberId },
      errorMessage: error.message,
    })
    return NextResponse.json({ error: 'Could not save the club rules' }, { status: 500 })
  }
  return NextResponse.json({ course_id: courseId, club_rules: parsed.value })
})
