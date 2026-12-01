export const dynamic = 'force-dynamic'

// GET /api/cron/event-photo-reminders
// Runs every 15 minutes (vercel.json). 5 hours after a calendar event's tee
// time (Greg, 2026-11-30) its host is asked, by push and email, for the photo
// that earns their credit. Once per event, and once per day at a venue. Only a
// host who can still earn it: never the Captain at the Captain venue, an event
// nobody else played in, or one whose photo is already in. Never a day late.
// Rules: src/lib/events/host-credit.ts.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { notifyMember } from '@/lib/notify'
import { NotificationTemplates } from '@/lib/push'
import { photoReminderDue } from '@/lib/events/host-credit'
import { loadPhotoRows } from '@/lib/events/host-photos'
import { noticeDate } from '@/lib/events/notices'
import { HOST_EVENT_GUEST_RATE_USD } from '@/lib/constants'
import type { EventRow } from '@/lib/events/rules'
import { logger } from '@/lib/logger'

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  }

  const admin = createAdminClient()
  const now = new Date()
  const day = (offset: number) => new Date(now.getTime() + offset * 864e5).toISOString().slice(0, 10)
  const { data, error } = await admin
    .from('events')
    .select('*')
    .neq('status', 'cancelled')
    .not('host_member_id', 'is', null)
    .gte('event_date', day(-2))
    .lte('event_date', day(1))
    .order('event_date')
    .order('tee_time')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const events = (data ?? []) as (EventRow & { photo_reminder_sent: boolean })[]
  const dayKey = (e: EventRow) => `${e.host_member_id} ${e.course_id} ${e.event_date}`
  const reminded = new Set(events.filter(e => e.photo_reminder_sent).map(dayKey))

  let sent = 0
  try {
    for (const row of await loadPhotoRows(admin, events.filter(e => !e.photo_reminder_sent), now)) {
      if (row.state !== 'open' || !photoReminderDue(row.event, row.timezone, now) || reminded.has(dayKey(row.event))) continue
      // Claim it first, so an overlapping run can't send twice.
      const { data: claimed } = await admin.from('events').update({ photo_reminder_sent: true }).eq('id', row.event.id).eq('photo_reminder_sent', false).select('id')
      if (!claimed?.length) continue
      reminded.add(dayKey(row.event))
      await notifyMember(
        row.event.host_member_id,
        NotificationTemplates.eventPhotoReminder(row.venueName, noticeDate(row.event.event_date), HOST_EVENT_GUEST_RATE_USD, row.event.id),
      )
      sent++
    }
  } catch (err) {
    logger.error('event-photo-reminders failed', { action: 'cron.event_photo_reminders', errorMessage: String(err) })
    return NextResponse.json({ error: 'Failed', sent }, { status: 500 })
  }
  logger.info('event-photo-reminders complete', { action: 'cron.event_photo_reminders', metadata: { checked: events.length, sent } })
  return NextResponse.json({ ok: true, checked: events.length, sent })
}
