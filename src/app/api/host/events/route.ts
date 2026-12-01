export const dynamic = 'force-dynamic'

// GET /api/host/events — the caller's old-style hosted rounds, with who was on
// them and their proofs (Host → Past rounds).
//
// There is no POST: hosts post calendar events instead (POST /api/calendar/manage;
// Greg, 2026-11-30).

import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { withHostAuth, type HostAuthContext } from '@/lib/auth/with-host-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { enrichHostedEvents } from '@/lib/hosts/events'
import type { HostedEvent } from '@/types'

export const GET = withHostAuth(async (_req: NextRequest, ctx: HostAuthContext) => {
  const admin = createAdminClient()

  // Proofs come along because the list is where a host looks to see whether
  // they've already submitted one. Without them every row's button read
  // "Upload pic" no matter what had been sent — the status can't answer it,
  // since a same-day upload deliberately leaves the event 'upcoming'.
  const { data, error } = await admin
    .from('hosted_events')
    .select('*, course:courses(id, name), proofs:hosted_event_proofs(id, image_url, created_at)')
    .eq('host_id', ctx.host.id)
    .order('event_date', { ascending: false })

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  // The roster comes with it: the list shows the faces of everyone on each
  // round, so the host can see who is coming without opening anything.
  const events = await enrichHostedEvents(admin, (data ?? []) as HostedEvent[], {
    withPlayers: true,
  })
  return NextResponse.json({ events })
})
