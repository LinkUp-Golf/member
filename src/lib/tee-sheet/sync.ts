// Runs a tee sheet sync for the Chrome extension, and reports on it.
// Server-only (service role).
//
//   startSync   the club's sheet in, the changes to make out
//   finishSync  what the extension did, and the sheet again: what's still
//               different is worked out from the sheet, not from its word
//   failSync    it couldn't read the sheet (signed out, the site changed)
//
// Greg hears only of what needs him: a failure, or a difference he hasn't been
// told of. /api/cron/tee-sheet-reminders watches for syncs that never came.

import { createHash, randomBytes, timingSafeEqual } from 'crypto'
import type { createAdminClient } from '@/lib/supabase-server'
import { notifyAdmins, kept } from '@/lib/notify'
import { NotificationTemplates } from '@/lib/push'
import { noticeDate, noticeTime } from '@/lib/events/notices'
import { logger } from '@/lib/logger'
import { buildPlan, loadSheetVenue } from './load'
import { changeText, SYNC_OVERDUE_HOURS, type SheetChange, type SheetProblem, type SheetReservation } from './plan'

type AdminClient = ReturnType<typeof createAdminClient>

const EXTENSION_KEY = 'tee_sheet_extension'

export type SyncMode = 'check' | 'enter'

export interface DoneChange extends SheetChange {
  ok?: boolean
  error?: string
}

export interface SyncRow {
  id: string
  course_id: string
  mode: SyncMode
  status: 'running' | 'done' | 'failed'
  changes: DoneChange[]
  pending: SheetChange[]
  problems: SheetProblem[]
  reservations: number
  error: string | null
  started_at: string
  finished_at: string | null
}

/** Why a sync failed, as the extension may put it, and as Greg reads it. */
export const FAIL_REASONS = {
  signed_out: 'You’re signed out of the Aviara portal. Sign in there in Chrome, leave that tab open, and try again from the extension.',
  blocked: 'The Aviara portal refused the request or asked for a check. Open it in Chrome and see what it says.',
  unreadable: 'The Aviara portal’s pages could not be read. They may have changed.',
  error: 'The sync stopped unexpectedly.',
} as const
export type FailReason = keyof typeof FAIL_REASONS

// ---- The extension's code ---------------------------------------------------

const hash = (code: string) => createHash('sha256').update(code).digest('hex')

/** A new code for the extension, shown once. The one before stops working. */
export async function connectExtension(admin: AdminClient, memberId: string): Promise<string> {
  const code = randomBytes(24).toString('base64url')
  const { error } = await admin.from('app_settings').upsert({
    key: EXTENSION_KEY,
    value: { hash: hash(code) },
    updated_at: new Date().toISOString(),
    updated_by: memberId,
  })
  if (error) throw new Error(error.message)
  return code
}

export async function disconnectExtension(admin: AdminClient): Promise<void> {
  const { error } = await admin.from('app_settings').delete().eq('key', EXTENSION_KEY)
  if (error) throw new Error(error.message)
}

async function storedHash(admin: AdminClient): Promise<string | null> {
  const { data, error } = await admin.from('app_settings').select('value').eq('key', EXTENSION_KEY).maybeSingle()
  if (error) throw new Error(error.message)
  const value = (data?.value as { hash?: unknown } | null)?.hash
  return typeof value === 'string' ? value : null
}

export async function extensionConnected(admin: AdminClient): Promise<boolean> {
  return (await storedHash(admin)) !== null
}

/** Whether an `Authorization: Bearer <code>` header carries the current code. */
export async function extensionAuthorised(admin: AdminClient, header: string | null): Promise<boolean> {
  const code = /^Bearer (\S{20,100})$/.exec(header ?? '')?.[1]
  if (!code) return false
  const stored = await storedHash(admin)
  if (!stored) return false
  const a = Buffer.from(hash(code))
  const b = Buffer.from(stored)
  return a.length === b.length && timingSafeEqual(a, b)
}

// ---- A sync -----------------------------------------------------------------

async function venueOrThrow(admin: AdminClient) {
  const venue = await loadSheetVenue(admin)
  if (!venue) throw new Error('No venue has its tee sheet synced (Admin → Courses), so there is nothing to sync.')
  return venue
}

export async function latestSyncs(admin: AdminClient, courseId: string, limit: number, status?: SyncRow['status']): Promise<SyncRow[]> {
  let q = admin.from('tee_sheet_syncs').select('*').eq('course_id', courseId)
  if (status) q = q.eq('status', status)
  const { data, error } = await q.order('started_at', { ascending: false }).limit(limit)
  if (error) throw new Error(error.message)
  return (data ?? []) as SyncRow[]
}

export async function startSync(admin: AdminClient, mode: SyncMode, reservations: readonly SheetReservation[], automatic = false) {
  const venue = await venueOrThrow(admin)
  const plan = await buildPlan(admin, venue, reservations)
  // On its own it leaves days with several foursomes to Greg. With nothing else
  // to enter, the extension is answered as for a check, so it shows them.
  const enter = mode === 'check' ? [] : automatic ? plan.changes.filter(c => !c.manual) : plan.changes
  const checkOnly = enter.length === 0
  const [before] = await latestSyncs(admin, venue.id, 1)
  const { data, error } = await admin
    .from('tee_sheet_syncs')
    .insert({
      course_id: venue.id,
      mode,
      automatic: mode === 'enter' && automatic,
      status: checkOnly ? 'done' : 'running',
      changes: enter,
      pending: plan.changes,
      problems: plan.problems,
      reservations: reservations.length,
      finished_at: checkOnly ? new Date().toISOString() : null,
    })
    .select('id')
    .single()
  if (error) throw new Error(error.message)
  if (checkOnly) tellIfNew(admin, before, plan.changes, plan.problems)
  return { run_id: data.id as string, mode: checkOnly ? ('check' as const) : mode, changes: checkOnly ? plan.changes : enter, problems: plan.problems }
}

export interface ChangeResult {
  confirmation: string
  slot: number
  ok: boolean
  error?: string
}

/** Null when there is no such run waiting for an answer. */
export async function finishSync(
  admin: AdminClient,
  runId: string,
  results: readonly ChangeResult[],
  reservations: readonly SheetReservation[],
): Promise<{ pending: SheetChange[]; problems: SheetProblem[] } | null> {
  const venue = await venueOrThrow(admin)
  const { data: run, error } = await admin.from('tee_sheet_syncs').select('*').eq('id', runId).eq('status', 'running').maybeSingle()
  if (error) throw new Error(error.message)
  if (!run) return null

  const plan = await buildPlan(admin, venue, reservations)
  const changes = ((run as SyncRow).changes ?? []).map(c => {
    const r = results.find(x => x.confirmation === c.confirmation && x.slot === c.slot)
    return { ...c, ok: r?.ok === true, ...(r?.ok === true ? {} : { error: r?.error ?? 'Not attempted.' }) }
  })
  const [before] = await latestSyncs(admin, venue.id, 1, 'done')
  const { error: saveError } = await admin
    .from('tee_sheet_syncs')
    .update({
      status: 'done',
      changes,
      pending: plan.changes,
      problems: plan.problems,
      reservations: reservations.length,
      finished_at: new Date().toISOString(),
    })
    .eq('id', runId)
  if (saveError) throw new Error(saveError.message)
  tellIfNew(admin, before, plan.changes, plan.problems)
  return { pending: plan.changes, problems: plan.problems }
}

export async function failSync(admin: AdminClient, reason: FailReason, runId?: string): Promise<void> {
  const venue = await venueOrThrow(admin)
  const [before] = await latestSyncs(admin, venue.id, 1)
  const finished_at = new Date().toISOString()
  const { error } = runId
    ? await admin.from('tee_sheet_syncs').update({ status: 'failed', error: reason, finished_at }).eq('id', runId).eq('status', 'running')
    : await admin.from('tee_sheet_syncs').insert({ course_id: venue.id, mode: 'check', status: 'failed', error: reason, finished_at })
  if (error) throw new Error(error.message)
  // Said once; the cron repeats it while no sync gets through.
  if (before?.status === 'failed' && before.error === reason) return
  void kept(notifyAdmins(NotificationTemplates.teeSheetSyncFailed(FAIL_REASONS[reason])))
}

// ---- Telling Greg -----------------------------------------------------------

const when = (x: { date: string; time: string }) => `${noticeDate(x.date)}, ${noticeTime(x.time)}`

/** One line per thing still to settle: changes not entered, then problems. */
export function needsYouLines(pending: readonly SheetChange[], problems: readonly SheetProblem[]): string[] {
  return [
    ...pending.map(c => `${when(c)}: ${changeText(c)} (${c.manual ? 'several foursomes that day, so yours to enter' : 'not entered yet'})`),
    ...problems.map(p => `${when(p)}: ${p.text}`),
  ]
}

function tellIfNew(admin: AdminClient, before: SyncRow | undefined, pending: readonly SheetChange[], problems: readonly SheetProblem[]) {
  const told = new Set(before?.status === 'done' ? needsYouLines(before.pending, before.problems) : [])
  const fresh = needsYouLines(pending, problems).filter(l => !told.has(l))
  if (!fresh.length) return
  void kept(notifyAdmins(NotificationTemplates.teeSheetNeedsYou(fresh)))
}

/** Whether the extension is entering changes by itself: it did so within the overdue limit. Unreadable = no. */
export async function syncIsEntering(admin: AdminClient, courseId: string, now: Date = new Date()): Promise<boolean> {
  try {
    const since = new Date(now.getTime() - SYNC_OVERDUE_HOURS * 3_600_000).toISOString()
    const { data, error } = await admin
      .from('tee_sheet_syncs')
      .select('id')
      .eq('course_id', courseId)
      .eq('automatic', true)
      .eq('status', 'done')
      .gte('finished_at', since)
      .limit(1)
    if (error) throw new Error(error.message)
    return !!data?.length
  } catch (err) {
    logger.warn('tee sheet: could not tell whether the sync is running', {
      action: 'tee_sheet.entering',
      errorMessage: err instanceof Error ? err.message : String(err),
    })
    return false
  }
}
