export const dynamic = 'force-dynamic'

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

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { extensionAuthorised, failSync, FAIL_REASONS, finishSync, startSync, type ChangeResult, type FailReason } from '@/lib/tee-sheet/sync'
import { parseReservations } from '@/lib/tee-sheet/plan'
import { validateUUID } from '@/lib/validation'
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

    // Empty isn't "no reservations": signed out, the portal answers with an
    // empty list.
    const reservations = parseReservations(body.reservations)
    if (!reservations?.length) return NextResponse.json({ error: 'The tee sheet could not be read in full.' }, { status: 400 })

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
