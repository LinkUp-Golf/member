export const dynamic = 'force-dynamic'

// POST /api/calendar/[id]/join    { guest_names?: string[], guest_note?: string } — join, or waitlist when full
// POST /api/calendar/[id]/claim   — a waitlisted member takes an open slot (first wins)
// POST /api/calendar/[id]/cancel  — cancel my sign-up; returns the terms it was on
//
// Rules first (src/lib/events/rules.ts), then the locking SQL functions
// (src/lib/events/join.ts). Former members can't join or claim
// (isApiClosedToFormerMember); they can still cancel.
//
// Joining (a slot, not the waitlist) and claiming send the tentative or
// confirmed notice — or, less than 72 hours before the tee time, mark the
// slot awaiting_confirmation and send the late-request notice to the member
// and the admins. Cancelling a slot tells the waitlist. The admins, and
// the host away from a synced venue (Aviara), hear of every slot taken or given up. Not yet: invoicing
// a late cancellation — cancelling on 'policy' terms is recorded but not
// invoiced (the policy is off while STRIPE_SECRET_KEY is unset).

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { validateUUID } from '@/lib/validation'
import {
  EVENT_ACTION_MESSAGES,
  cancelEventRegistration,
  claimEventSlot,
  joinEvent,
  loadEventForJoin,
} from '@/lib/events/join'
import { cancelTerms, type RegistrationRow } from '@/lib/events/rules'
import { noticeGuestsRequested, noticeJoined, noticeLateRequest, noticeRosterChanged, noticeSlotOpen } from '@/lib/events/notify'
import { logger } from '@/lib/logger'
import { isHiddenFrom } from '@/lib/hosts/restrictions'
import { loadViewerRestrictions } from '@/lib/hosts/restrictions-store'
import { trialExpiryFor } from '@/lib/partners/store'
import { trialAllowsDate } from '@/lib/partners/trial'
import { hostGraceEndFor } from '@/lib/hosts/assessment-store'
import { recordEventAttempt } from '@/lib/events/attempt-log'
import type { AttemptOutcome, EventAttemptAction } from '@/lib/events/attempts'
import type { AuthContext } from '@/lib/auth/types'

function parts(req: NextRequest): { id: string; action: string } {
  const segs = req.nextUrl.pathname.split('/').filter(Boolean)
  return { id: segs.at(-2) ?? '', action: segs.at(-1) ?? '' }
}

async function sendJoinNotice(admin: ReturnType<typeof createAdminClient>, eventId: string, reg: RegistrationRow, guestNote = '') {
  const loaded = await loadEventForJoin(admin, eventId)
  if (!loaded) {
    logger.error('events: sign-up notices not sent, event could not be read', {
      action: 'events.join_notice',
      metadata: { event_id: eventId, registration_id: reg.id },
    })
    return
  }
  if (reg.guests_requested) void noticeGuestsRequested(admin, loaded.event, reg.id, guestNote)
  if (reg.awaiting_confirmation) {
    void noticeLateRequest(admin, loaded.event, reg.member_id)
    void noticeRosterChanged(admin, loaded.event, reg.id, 'pending')
    return
  }
  void noticeJoined(admin, loaded.event, reg.member_id)
  void noticeRosterChanged(admin, loaded.event, reg.id, 'joined')
}

const fail = (error: keyof typeof EVENT_ACTION_MESSAGES, status = 409) =>
  NextResponse.json({ error: EVENT_ACTION_MESSAGES[error], code: error }, { status })

const ATTEMPTS: readonly string[] = ['join', 'claim', 'cancel']

export const POST = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const { id, action } = parts(req)
  if (!validateUUID(id, 'id').valid) return fail('event_not_found', 404)
  if (!ATTEMPTS.includes(action)) return NextResponse.json({ error: 'Unknown action' }, { status: 404 })
  const attempt = action as EventAttemptAction

  // Every attempt is recorded with how it ended, so "the app wouldn't let me"
  // can be answered from Admin → Analytics (src/lib/events/attempts.ts).
  const record = (outcome: AttemptOutcome, code?: string) =>
    void recordEventAttempt({ memberId: ctx.memberId, eventId: id, action: attempt, outcome, code, courseId: ctx.homeCourseId })
  const refuse = (error: keyof typeof EVENT_ACTION_MESSAGES, status = 409, reason?: string) => {
    record({ ok: false, reason: reason ?? EVENT_ACTION_MESSAGES[error] }, error)
    return fail(error, status)
  }

  try {
    return await handle(req, ctx, id, attempt, refuse, record)
  } catch (err) {
    record({ ok: false, reason: `server error: ${err instanceof Error ? err.message : String(err)}` }, 'server_error')
    throw err
  }
})

async function handle(
  req: NextRequest,
  ctx: AuthContext,
  id: string,
  action: EventAttemptAction,
  fail: (error: keyof typeof EVENT_ACTION_MESSAGES, status?: number, reason?: string) => NextResponse,
  record: (outcome: AttemptOutcome, code?: string) => void,
): Promise<NextResponse> {
  const admin = createAdminClient()

  // A member a host restricted can't join or claim that host's events: to them
  // the event doesn't exist (src/lib/hosts/restrictions.ts).
  if (action === 'join' || action === 'claim') {
    const { data: target } = await admin.from('events').select('id, host_member_id, event_date').eq('id', id).maybeSingle()
    if (target && isHiddenFrom(target, await loadViewerRestrictions(admin, ctx.memberId, ctx.isAdmin))) {
      return fail('event_not_found', 404, 'the host restricted this member (they were told the event no longer exists)')
    }
    // Someone on a partner's free month joins only events before it ends
    // (src/lib/partners/trial.ts, Greg 2026-12-07).
    const trialEnds = target ? await trialExpiryFor(admin, ctx.memberId, ctx.isAdmin) : null
    if (target && trialEnds && !trialAllowsDate(trialEnds, target.event_date as string)) return fail('after_trial')
    // A revoked host in their last days as a member, the same (src/lib/hosts/assessment.ts).
    const graceEnds = target && !trialEnds ? await hostGraceEndFor(admin, ctx.memberId, ctx.isAdmin) : null
    if (target && graceEnds && (target.event_date as string) >= graceEnds) return fail('after_host_access')
  }

  if (action === 'join') {
    const body = (await req.json().catch(() => ({}))) as { guest_names?: unknown; guest_note?: unknown }
    const guestNames = Array.isArray(body.guest_names)
      ? body.guest_names.filter((n): n is string => typeof n === 'string').map(n => n.slice(0, 80))
      : []
    // Who the extra guest is, in the member's words: passed on with the request, not stored.
    const guestNote = typeof body.guest_note === 'string' ? body.guest_note.replace(/\s+/g, ' ').trim().slice(0, 200) : ''
    const result = await joinEvent(admin, { eventId: id, memberId: ctx.memberId, guestNames })
    if (!result.ok) return fail(result.error)
    // A slot (not a waitlist place) gets the tentative or confirmed notice,
    // or, under 72 hours out, the late-request notice (and the admins hear).
    if (result.value.status === 'joined') await sendJoinNotice(admin, id, result.value, guestNote)
    record({ ok: true, status: result.value.status === 'waitlisted' ? 'waitlisted' : 'joined', late: !!result.value.awaiting_confirmation })
    return NextResponse.json({ registration: result.value })
  }

  if (action === 'claim') {
    const result = await claimEventSlot(admin, { eventId: id, memberId: ctx.memberId })
    if (!result.ok) return fail(result.error)
    await sendJoinNotice(admin, id, result.value)
    record({ ok: true, status: 'joined', late: !!result.value.awaiting_confirmation })
    return NextResponse.json({ registration: result.value })
  }

  if (action === 'cancel') {
    const loaded = await loadEventForJoin(admin, id)
    if (!loaded) return fail('event_not_found', 404)
    const mine = loaded.registrations.find(r => r.member_id === ctx.memberId && r.status !== 'cancelled')
    if (!mine) return fail('not_joined')
    const terms = cancelTerms(loaded.event, mine)
    const result = await cancelEventRegistration(admin, { registrationId: mine.id, cancelledBy: ctx.memberId })
    if (!result.ok) return fail(result.error)
    // A freed slot goes to the waitlist, all told at once.
    if (mine.status === 'joined') {
      void noticeSlotOpen(admin, loaded.event, result.value)
      void noticeRosterChanged(admin, loaded.event, mine.id, 'cancelled')
    }
    record({ ok: true, status: 'joined' })
    return NextResponse.json({ cancelled: true, terms, slots_open: result.value })
  }

  return NextResponse.json({ error: 'Unknown action' }, { status: 404 })
}
