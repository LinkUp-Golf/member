export const dynamic = 'force-dynamic'

// POST /api/calendar/manage/hosts   { ids?: string[] }
//
// Events from today on at a Captain venue that the Captain isn't hosting.
// Greg hosts every Aviara event unless it's changed by hand (2026-11-30).
// Without `ids` it only lists them; with them, makes the Captain the host of
// those. No member is notified and nobody may cancel free because of it: it
// corrects the record, it isn't a change of plan. Admins only.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { captainHosts, memberNames } from '@/lib/events/manage'
import { planCaptainHosts, type HostEvent, type HostReg } from '@/lib/events/captain-hosts'

export const POST = withAdminAuth(async (req: NextRequest) => {
  const body = (await req.json().catch(() => ({}))) as { ids?: unknown }
  const ids = Array.isArray(body.ids) ? new Set(body.ids.filter((k): k is string => typeof k === 'string')) : null
  const admin = createAdminClient()
  const captains = await captainHosts(admin)
  if (!captains.size) return NextResponse.json({ events: [] })

  const { data: events, error } = await admin
    .from('events')
    .select('id, course_id, event_date, tee_time, actual_tee_time, foursomes, host_member_id')
    .in('course_id', [...captains.keys()])
    .eq('status', 'scheduled')
    .gte('event_date', todayAtVenue(AVIARA_TIMEZONE))
    .order('event_date')
    .order('tee_time')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const list = (events ?? []) as HostEvent[]
  const regs: HostReg[] = []
  for (let i = 0; i < list.length; i += 50) {
    const { data, error: regError } = await admin
      .from('event_registrations')
      .select('event_id, member_id, guests, status')
      .in('event_id', list.slice(i, i + 50).map(e => e.id))
      .eq('status', 'joined')
    if (regError) return NextResponse.json({ error: regError.message }, { status: 500 })
    regs.push(...((data ?? []) as HostReg[]))
  }
  const plan = planCaptainHosts(list, regs, captains)

  if (ids) {
    let changed = 0
    for (const p of plan) {
      if (!ids.has(p.id) || p.note === 'guests') continue
      const { data, error: saveError } = await admin
        .from('events')
        .update({ host_member_id: p.captain })
        .eq('id', p.id)
        .eq('status', 'scheduled')
        .select('id')
      if (saveError) return NextResponse.json({ error: saveError.message, changed }, { status: 500 })
      changed += data?.length ?? 0
    }
    return NextResponse.json({ changed })
  }

  const names = await memberNames(admin, [...new Set(plan.flatMap(p => [p.captain, p.host]).filter((x): x is string => !!x))])
  return NextResponse.json({
    events: plan.map(p => ({ ...p, captain: names.get(p.captain) ?? 'the Captain', host: p.host ? names.get(p.host) ?? 'Member' : null })),
  })
})
