export const dynamic = 'force-dynamic'

// GET /api/cron/event-unconfirmed-warnings
// Runs daily (vercel.json: "0 16 * * *", 8 AM Pacific).
//
// Greg (2026-11-28): a host is warned when their event still isn't confirmed
// with the course 6 days out; at the Captain venue (Aviara) the Captain is
// warned 30 days out. The days are the venue's `unconfirmed_warning_days`.
// Sent once per event (events.unconfirmed_warning_sent), to the event's host
// and, at a Captain venue, to the community's Captain too. An event with no
// host (a public course) warns the Captain.
//
// Rule: unconfirmedWarningDue in src/lib/events/rules.ts.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { notifyMembers } from '@/lib/notify'
import { NotificationTemplates } from '@/lib/push'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { daysUntil } from '@/lib/bookings/lead-time'
import { noticeDate, noticeTime } from '@/lib/events/notices'
import { effectiveTeeTime, takenSlots, unconfirmedWarningDue, type EventRow } from '@/lib/events/rules'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { logger } from '@/lib/logger'

export async function GET(request: NextRequest) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  }

  const admin = createAdminClient()
  const today = todayAtVenue(AVIARA_TIMEZONE)
  const until = new Date(Date.parse(`${today}T00:00:00Z`) + 366 * 864e5).toISOString().slice(0, 10)

  const { data: events, error } = await admin
    .from('events')
    .select('*')
    .eq('status', 'scheduled')
    .eq('confirmed_with_course', false)
    .eq('unconfirmed_warning_sent', false)
    .gte('event_date', today)
    .lte('event_date', until)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const courseIds = [...new Set((events ?? []).map(e => e.course_id as string))]
  const { data: courses } = courseIds.length
    ? await admin.from('courses').select('id, name, timezone, unconfirmed_warning_days, community_id').in('id', courseIds)
    : { data: [] }
  const courseById = new Map((courses ?? []).map(c => [c.id as string, c]))
  const communityIds = [...new Set((courses ?? []).map(c => c.community_id).filter(Boolean))] as string[]
  const { data: communities } = communityIds.length
    ? await admin.from('communities').select('id, captain_member_id, captain_venue_id').in('id', communityIds)
    : { data: [] }
  const communityById = new Map((communities ?? []).map(c => [c.id as string, c]))

  const results = { checked: (events ?? []).length, sent: 0, errors: 0 }

  for (const event of (events ?? []) as (EventRow & { unconfirmed_warning_sent: boolean })[]) {
    const course = courseById.get(event.course_id)
    if (!course) continue
    const venueToday = todayAtVenue(course.timezone || AVIARA_TIMEZONE)
    if (!unconfirmedWarningDue(event, course.unconfirmed_warning_days ?? 6, venueToday)) continue

    const community = course.community_id ? communityById.get(course.community_id) : undefined
    const atCaptainVenue = !!community && community.captain_venue_id === course.id
    const recipients = [
      event.host_member_id,
      atCaptainVenue || !event.host_member_id ? community?.captain_member_id : null,
    ].filter((id): id is string => !!id)
    if (recipients.length === 0) continue

    // Claim it first, so a rerun can't send twice.
    const { data: claimed } = await admin
      .from('events')
      .update({ unconfirmed_warning_sent: true })
      .eq('id', event.id)
      .eq('unconfirmed_warning_sent', false)
      .select('id')
    if (!claimed?.length) continue

    try {
      const { data: regs } = await admin.from('event_registrations').select('member_id, guests, status').eq('event_id', event.id)
      // A host who isn't an admin can't open Admin → Calendar.
      const { data: admins } = await admin.from('members').select('id').in('id', recipients).eq('is_admin', true)
      const hostOnly = recipients.filter(id => id === event.host_member_id && !(admins ?? []).some(a => a.id === id))
      for (const forHost of [true, false]) {
        const to = recipients.filter(id => hostOnly.includes(id) === forHost)
        if (to.length === 0) continue
        await notifyMembers(to, NotificationTemplates.eventUnconfirmed(
          course.name,
          noticeDate(event.event_date),
          noticeTime(effectiveTeeTime(event)),
          daysUntil(event.event_date, venueToday),
          takenSlots(event, regs ?? []),
          forHost,
        ))
      }
      results.sent++
    } catch (err) {
      results.errors++
      await admin.from('events').update({ unconfirmed_warning_sent: false }).eq('id', event.id)
      logger.error('event-unconfirmed-warnings: failed', {
        action: 'cron.event_unconfirmed_warnings',
        metadata: { event_id: event.id },
        errorMessage: err instanceof Error ? err.message : String(err),
      })
    }
  }

  logger.info('event-unconfirmed-warnings complete', { action: 'cron.event_unconfirmed_warnings', metadata: results })
  return NextResponse.json({ ok: true, ...results })
}
