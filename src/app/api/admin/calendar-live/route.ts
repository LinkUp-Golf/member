export const dynamic = 'force-dynamic'

// GET /api/admin/calendar-live           → { live }
// PUT /api/admin/calendar-live { live }  → { live }
//
// The switch that makes the community calendar members' place to book
// (src/lib/calendar/live.ts). Admins only.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { calendarLive, setCalendarLive } from '@/lib/calendar/live'
import { logger } from '@/lib/logger'
import type { AuthContext } from '@/lib/auth/types'

export const GET = withAdminAuth(async () => NextResponse.json({ live: await calendarLive() }))

export const PUT = withAdminAuth(async (req: NextRequest, ctx: AuthContext) => {
  const body = (await req.json().catch(() => ({}))) as { live?: unknown }
  if (typeof body.live !== 'boolean') return NextResponse.json({ error: 'live must be true or false' }, { status: 400 })
  try {
    await setCalendarLive(body.live, ctx.memberId)
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not save' }, { status: 500 })
  }
  logger.info('community calendar switched', { action: 'calendar.live', metadata: { live: body.live, by: ctx.memberId } })
  return NextResponse.json({ live: body.live })
})
