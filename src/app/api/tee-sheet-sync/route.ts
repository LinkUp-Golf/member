export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store' // else Supabase reads are cached for a year (CLAUDE.md, gotcha 7)

// The Chrome extension's side of the tee sheet sync (chrome-extension/aviara-sync,
// src/lib/tee-sheet/sync.ts). Not a member session: `Authorization: Bearer
// <code>`, the code an admin made on Admin → Tee Sheet.
//
// POST { action: 'plan', mode: 'check'|'enter', automatic?, reservations }
//   → { run_id, mode, changes, problems }
//   Automatic, days with several foursomes are left out of the changes to make;
//   when that leaves none, mode is 'check' and changes are those waiting.
//   'enter' is honoured on production only: staging's test sign-ups must never
//   reach the club's real tee sheet, so there it's answered as a check, with
//   no changes to make.
// POST { action: 'result', run_id, results, reservations } → { pending, problems }
// POST { action: 'failed', reason, run_id? } → { noted }
// POST { action: 'booking_days', reservations, last_open } → { days, skipped, open }
//   The daily booking (src/lib/tee-sheet/booking.ts): which dates to book and
//   how to choose the time; `open` is earlier dates with nothing on them, to
//   try again at every sync. Production only; elsewhere no days.
// POST { action: 'booked', booked: [{date, time, confirmation, opened_up?}], missed: [{date, reason}] } → { lines }
//   Puts each booking on the calendar and emails admins one line per date.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { extensionAuthorised, failSync, FAIL_REASONS, finishSync, startSync, type ChangeResult, type FailReason } from '@/lib/tee-sheet/sync'
import { parseReservations } from '@/lib/tee-sheet/plan'
import { validateUUID } from '@/lib/validation'
import { loadBookingDays, recordBookings, type MissedDay } from '@/lib/tee-sheet/booking-store'
import type { BookedTeeTime } from '@/lib/tee-sheet/booking'
import { logger } from '@/lib/logger'

const PRODUCTION_URL = 'https://app.linkup.golf'

function parseResults(value: unknown): ChangeResult[] | null {
  if (!Array.isArray(value) || value.length > 1600) return null
  const out: ChangeResult[] = []
  for (const raw of value) {
    const r = (raw ?? {}) as Record<string, unknown>
    if (typeof r.confirmation !== 'string' || !Number.isInteger(r.slot) || typeof r.ok !== 'boolean') return null
    out.push({
      confirmation: r.confirmation,
      slot: r.slot as number,
      ok: r.ok,
      ...(typeof r.error === 'string' ? { error: r.error.slice(0, 200) } : {}),
    })
  }
  return out
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/

function parseBooked(value: unknown): BookedTeeTime[] | null {
  if (!Array.isArray(value) || value.length > 100) return null
  const out: BookedTeeTime[] = []
  for (const raw of value) {
    const r = (raw ?? {}) as Record<string, unknown>
    if (typeof r.date !== 'string' || !DATE_RE.test(r.date) || typeof r.time !== 'string' || !TIME_RE.test(r.time)) return null
    if (typeof r.confirmation !== 'string' || !/^\d{1,15}$/.test(r.confirmation)) return null
    out.push({ date: r.date, time: r.time, confirmation: r.confirmation, ...(r.opened_up === true ? { openedUp: true } : {}) })
  }
  return out
}

function parseMissed(value: unknown): MissedDay[] | null {
  if (value === undefined) return []
  if (!Array.isArray(value) || value.length > 100) return null
  const out: MissedDay[] = []
  for (const raw of value) {
    const r = (raw ?? {}) as Record<string, unknown>
    if (typeof r.date !== 'string' || !DATE_RE.test(r.date) || typeof r.reason !== 'string') return null
    out.push({ date: r.date, reason: r.reason.slice(0, 200) })
  }
  return out
}

export async function POST(req: NextRequest) {
  const admin = createAdminClient()
  try {
    if (!(await extensionAuthorised(admin, req.headers.get('authorization')))) {
      return NextResponse.json({ error: 'This code isn’t connected. Make a new one on Admin → Tee Sheet.' }, { status: 401 })
    }
    const body = ((await req.json().catch(() => null)) ?? {}) as Record<string, unknown>
    const runId = typeof body.run_id === 'string' && validateUUID(body.run_id, 'run_id').valid ? body.run_id : undefined

    if (body.action === 'failed') {
      const reason: FailReason =
        typeof body.reason === 'string' && Object.keys(FAIL_REASONS).includes(body.reason) ? (body.reason as FailReason) : 'error'
      await failSync(admin, reason, runId)
      return NextResponse.json({ noted: true, message: FAIL_REASONS[reason] })
    }

    if (body.action === 'booked') {
      const booked = parseBooked(body.booked)
      const missed = parseMissed(body.missed)
      if (!booked || !missed) return NextResponse.json({ error: 'The bookings could not be read.' }, { status: 400 })
      if (process.env.NEXT_PUBLIC_APP_URL !== PRODUCTION_URL) return NextResponse.json({ lines: [] })
      return NextResponse.json({ lines: await recordBookings(admin, booked, missed) })
    }

    // Empty isn't "no reservations": signed out, the portal answers with an
    // empty list.
    const reservations = parseReservations(body.reservations)
    if (!reservations?.length) return NextResponse.json({ error: 'The tee sheet could not be read in full.' }, { status: 400 })

    if (body.action === 'booking_days') {
      const lastOpen = typeof body.last_open === 'string' && DATE_RE.test(body.last_open) ? body.last_open : null
      if (!lastOpen) return NextResponse.json({ error: 'Which is the last date open?' }, { status: 400 })
      // Staging's sheet is the real club's: it never books.
      if (process.env.NEXT_PUBLIC_APP_URL !== PRODUCTION_URL) return NextResponse.json({ days: [], skipped: [], open: [] })
      return NextResponse.json(await loadBookingDays(admin, reservations, lastOpen))
    }
    if (body.action === 'plan') {
      const mode = body.mode === 'enter' && process.env.NEXT_PUBLIC_APP_URL === PRODUCTION_URL ? 'enter' : 'check'
      return NextResponse.json(await startSync(admin, mode, reservations, body.automatic === true))
    }
    if (body.action === 'result') {
      const results = parseResults(body.results)
      if (!runId || !results) return NextResponse.json({ error: 'Which sync?' }, { status: 400 })
      const done = await finishSync(admin, runId, results, reservations)
      return done
        ? NextResponse.json(done)
        : NextResponse.json({ error: 'That sync has already finished.' }, { status: 409 })
    }
    return NextResponse.json({ error: 'Unknown action' }, { status: 400 })
  } catch (err) {
    logger.error('tee sheet sync: failed', {
      action: 'tee_sheet.sync',
      errorMessage: err instanceof Error ? err.message : String(err),
    })
    return NextResponse.json({ error: 'The app could not work out the sync.' }, { status: 500 })
  }
}
