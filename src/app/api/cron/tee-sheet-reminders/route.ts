export const dynamic = 'force-dynamic'

// GET /api/cron/tee-sheet-reminders
// Runs hourly (vercel.json: "0 * * * *"); sends at 8, 12, 16 and 20 venue time.
//
// While the Captain venue's tee sheet still has changes to enter
// (src/lib/tee-sheet/todo.ts) the admins are told again, by push and email,
// until it's empty. A list that can't be read is reported as that: silence
// would read as "all entered".

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { notifyAdmins } from '@/lib/notify'
import { NotificationTemplates } from '@/lib/push'
import { noticeDate, noticeTime } from '@/lib/events/notices'
import { loadTeeSheets } from '@/lib/tee-sheet/load'
import { reminderDue, reminderLines } from '@/lib/tee-sheet/todo'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { logger } from '@/lib/logger'

export async function GET(request: NextRequest) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  }

  const now = new Date()
  let sent = 0
  try {
    for (const venue of await loadTeeSheets(createAdminClient(), now)) {
      if (!reminderDue(now, venue.timezone)) continue
      const lines = reminderLines(venue.groups, (date, time) => `${noticeDate(date)}, ${noticeTime(time)}`)
      if (!lines.length) continue
      await notifyAdmins(NotificationTemplates.teeSheetReminder(lines))
      sent++
    }
  } catch (err) {
    logger.error('tee-sheet-reminders: failed', {
      action: 'cron.tee_sheet_reminders',
      errorMessage: err instanceof Error ? err.message : String(err),
    })
    if (reminderDue(now, AVIARA_TIMEZONE)) await notifyAdmins(NotificationTemplates.teeSheetCheckFailed())
    return NextResponse.json({ ok: false }, { status: 500 })
  }

  return NextResponse.json({ ok: true, sent })
}
