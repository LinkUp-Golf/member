export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store' // else Supabase reads are cached for a year (CLAUDE.md, gotcha 7)

// GET /api/cron/tee-sheet-reminders
// Runs hourly (vercel.json: "0 * * * *"); acts at 8, 12, 16 and 20 venue time,
// once the Chrome extension has been connected (Admin → Tee Sheet).
//
// Says when the tee sheet sync hasn't run (the computer is off, or signed out
// of the club's portal): the one failure the extension can't report itself.
// At 8 it also repeats what the last sync left for somebody to settle, and at
// every check any change the sync should have entered itself. If this can't be worked out, it
// says that: silence would read as "all in order".

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { notifyAdmins } from '@/lib/notify'
import { NotificationTemplates } from '@/lib/push'
import { loadSheetVenue } from '@/lib/tee-sheet/load'
import { extensionConnected, FAIL_REASONS, latestSyncs, needsYouLines, type FailReason } from '@/lib/tee-sheet/sync'
import { CHECK_HOURS, syncOverdue, venueHour } from '@/lib/tee-sheet/plan'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { logger } from '@/lib/logger'

export async function GET(request: NextRequest) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  }

  const now = new Date()
  try {
    const admin = createAdminClient()
    const venue = await loadSheetVenue(admin)
    const hour = venueHour(now, venue?.timezone ?? AVIARA_TIMEZONE)
    if (!venue || !CHECK_HOURS.includes(hour) || !(await extensionConnected(admin))) return NextResponse.json({ ok: true, sent: false })

    const [[latest], [done]] = await Promise.all([latestSyncs(admin, venue.id, 1), latestSyncs(admin, venue.id, 1, 'done')])
    const lastDone = done ? new Date(done.finished_at ?? done.started_at) : null
    if (syncOverdue(lastDone, now, hour)) {
      const why = latest?.status === 'failed' ? FAIL_REASONS[(latest.error ?? 'error') as FailReason] ?? FAIL_REASONS.error : null
      const hours = lastDone ? Math.floor((now.getTime() - lastDone.getTime()) / 3_600_000) : null
      await notifyAdmins(NotificationTemplates.teeSheetOverdue(hours, why))
      return NextResponse.json({ ok: true, sent: 'overdue' })
    }

    // Several foursomes that day: Greg's to enter when he chooses, so once a day.
    const lines = needsYouLines((done?.pending ?? []).filter(c => hour === 8 || !c.manual), hour === 8 ? (done?.problems ?? []).filter(p => p.kind === 'attention') : [])
    if (lines.length) await notifyAdmins(NotificationTemplates.teeSheetNeedsYou(lines))
    return NextResponse.json({ ok: true, sent: lines.length ? 'needs_you' : false })
  } catch (err) {
    logger.error('tee-sheet-reminders: failed', {
      action: 'cron.tee_sheet_reminders',
      errorMessage: err instanceof Error ? err.message : String(err),
    })
    if (CHECK_HOURS.includes(venueHour(now, AVIARA_TIMEZONE))) await notifyAdmins(NotificationTemplates.teeSheetCheckFailed())
    return NextResponse.json({ ok: false }, { status: 500 })
  }
}
