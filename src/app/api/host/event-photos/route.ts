export const dynamic = 'force-dynamic'

// GET /api/host/event-photos — the caller's calendar events of the last 60 days
// that can earn credit: waiting for a photo, sent, turned down or paid. Events
// that can't (the Captain's own at the Captain venue, nobody playing, another
// photo that day) are left out. Rules: src/lib/events/host-credit.ts.

import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { withHostAuth, type HostAuthContext } from '@/lib/auth/with-host-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { canSendPhoto, PHOTO_LOOKBACK_DAYS } from '@/lib/events/host-credit'
import { loadPhotoRows } from '@/lib/events/host-photos'
import { effectiveTeeTime, type EventRow } from '@/lib/events/rules'
import { logger } from '@/lib/logger'

export const GET = withHostAuth(async (_req: NextRequest, ctx: HostAuthContext) => {
  const admin = createAdminClient()
  const today = todayAtVenue(AVIARA_TIMEZONE)
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - PHOTO_LOOKBACK_DAYS * 864e5).toISOString().slice(0, 10)
  const { data, error } = await admin
    .from('events')
    .select('*')
    .eq('host_member_id', ctx.memberId)
    .gte('event_date', from)
    .lte('event_date', today)
    .order('event_date', { ascending: false })
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  try {
    const rows = await loadPhotoRows(admin, (data ?? []) as EventRow[], new Date())
    return NextResponse.json({
      photos: rows
        .filter(r => canSendPhoto(r.state) || r.state === 'approved')
        .map(r => ({
          event_id: r.event.id,
          venue_name: r.venueName,
          event_date: r.event.event_date,
          tee_time: effectiveTeeTime(r.event),
          state: r.state,
          image_url: r.proof?.image_url ?? null,
          decline_reason: r.state === 'declined' ? r.proof?.decline_reason ?? null : null,
        })),
    })
  } catch (err) {
    logger.error('host photos could not be loaded', { action: 'host.event_photos', errorMessage: String(err) })
    return NextResponse.json({ error: 'Could not load your photos.' }, { status: 500 })
  }
})
