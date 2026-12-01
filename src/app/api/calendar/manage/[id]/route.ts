export const dynamic = 'force-dynamic'

// PATCH  /api/calendar/manage/[id] — edit an event, or confirm it with the course
//   (confirmed_with_course: true, with the actual tee time). A change members
//   need to hear about (date, tee time, price, venue, host) stamps changed_at,
//   which lets everyone who joined before it cancel free; the response lists
//   the changes and warns when the actual tee time is over 30 minutes off.
// DELETE /api/calendar/manage/[id] — cancels the event (kept, status
//   'cancelled', so members' sign-ups and history stay readable).
//
// Who may: canEditEvent (admins; the Captain in their community; a Host only an
// event they host, and not once it's past).
//
// Members signed up are told (src/lib/events/notify.ts): the confirmation with
// any changes called out, a change notice, or the cancellation; more foursomes
// tell the waitlist.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { loadActor } from '@/lib/communities/actor'
import { canEditEvent, canManageEventsAt, isPastForHost, namedHostProblem } from '@/lib/communities/permissions'
import { exceedsDailyCap, parseEventPatch } from '@/lib/events/input'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { AVIARA_TIMEZONE, DEFAULT_MAX_PLAYERS_PER_DAY } from '@/lib/constants'
import { hostOptionsByVenue, postedSlotsByDate } from '@/lib/events/manage'
import { eventChanges, isMaterialChange, openSlots, teeTimeShiftNeedsWarning, type EventRow } from '@/lib/events/rules'
import { loadEventForJoin } from '@/lib/events/join'
import { noticeCancelled, noticeEdited, noticeSlotOpen } from '@/lib/events/notify'
import type { AuthContext } from '@/lib/auth/types'

function idFrom(req: NextRequest): string {
  return req.nextUrl.pathname.split('/').filter(Boolean).pop() ?? ''
}

async function loadForManage(admin: ReturnType<typeof createAdminClient>, ctx: AuthContext, id: string) {
  const { data: event } = await admin.from('events').select('*').eq('id', id).maybeSingle()
  if (!event) return { ok: false as const, error: NextResponse.json({ error: 'That event no longer exists.' }, { status: 404 }) }
  const { data: venue } = await admin
    .from('courses')
    .select('id, name, community_id, timezone, max_players_per_day')
    .eq('id', event.course_id)
    .maybeSingle()
  const actor = await loadActor(admin, ctx.memberId, ctx.isAdmin)
  if (!venue || !canEditEvent(actor, venue, event as EventRow)) {
    return { ok: false as const, error: NextResponse.json({ error: 'You can’t manage this event.' }, { status: 403 }) }
  }
  if (isPastForHost(actor, venue, event.event_date, todayAtVenue(venue.timezone || AVIARA_TIMEZONE))) {
    return { ok: false as const, error: NextResponse.json({ error: 'That event has already happened.' }, { status: 409 }) }
  }
  return { ok: true as const, event: event as EventRow & Record<string, unknown>, venue, actor }
}

export const PATCH = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const admin = createAdminClient()
  const loaded = await loadForManage(admin, ctx, idFrom(req))
  if (!loaded.ok) return loaded.error
  const { event, actor } = loaded

  const parsed = parseEventPatch((await req.json().catch(() => ({}))) as Record<string, unknown>)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
  const patch = parsed.value
  if (event.status !== 'scheduled') return NextResponse.json({ error: 'This event was cancelled.' }, { status: 409 })

  // Moving it to another venue needs the right to post there too.
  let venue = loaded.venue
  if (patch.course_id && patch.course_id !== event.course_id) {
    const { data: target } = await admin
      .from('courses')
      .select('id, name, community_id, timezone, max_players_per_day, approval_status')
      .eq('id', patch.course_id)
      .maybeSingle()
    if (!target || target.approval_status !== 'active' || !canManageEventsAt(actor, target)) {
      return NextResponse.json({ error: 'You can’t move this event to that venue.' }, { status: 403 })
    }
    venue = target
  }

  const after = { ...event, ...patch } as EventRow
  if (isPastForHost(actor, venue, after.event_date, todayAtVenue(venue.timezone || AVIARA_TIMEZONE))) {
    return NextResponse.json({ error: 'That date has passed.' }, { status: 400 })
  }
  const moved = after.course_id !== event.course_id
  if (moved || after.host_member_id !== event.host_member_id) {
    const options = await hostOptionsByVenue(admin, [{ ...venue, max_players_per_day: venue.max_players_per_day ?? DEFAULT_MAX_PLAYERS_PER_DAY }])
    const problem = namedHostProblem(actor, venue, after.host_member_id, (options[venue.id] ?? []).map(p => p.id), moved ? null : event.host_member_id)
    if (problem) return NextResponse.json({ error: problem }, { status: 403 })
  }
  if (patch.event_date || patch.foursomes || patch.course_id) {
    const posted = await postedSlotsByDate(admin, after.course_id, [after.event_date], event.id)
    const cap = venue.max_players_per_day ?? 15
    if (exceedsDailyCap(posted.get(after.event_date) ?? 0, after.foursomes, cap)) {
      return NextResponse.json({ error: `That would pass this venue’s limit of ${cap} players a day.` }, { status: 409 })
    }
  }

  const changes = eventChanges(event, after)
  const update: Record<string, unknown> = { ...patch }
  if (isMaterialChange(changes)) update.changed_at = new Date().toISOString()
  if (patch.confirmed_with_course === true && !event.confirmed_with_course) {
    update.confirmed_at = new Date().toISOString()
    update.confirmed_by = ctx.memberId
  }
  if (patch.confirmed_with_course === false) {
    update.confirmed_at = null
    update.confirmed_by = null
  }

  const { data, error } = await admin.from('events').update(update).eq('id', event.id).select('*').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const { count } = await admin
    .from('event_registrations')
    .select('id', { count: 'exact', head: true })
    .eq('event_id', event.id)
    .neq('status', 'cancelled')

  // Tell members: the confirmation (with changes called out), or the change.
  const justConfirmed = patch.confirmed_with_course === true && !event.confirmed_with_course
  void noticeEdited(admin, data as EventRow, changes, justConfirmed)
  // More foursomes can open slots for the waitlist.
  if (after.foursomes > event.foursomes) {
    const reloaded = await loadEventForJoin(admin, event.id)
    if (reloaded) void noticeSlotOpen(admin, reloaded.event, openSlots(reloaded.event, reloaded.registrations))
  }

  return NextResponse.json({
    event: data,
    changes,
    signed_up: count ?? 0,
    tee_time_warning: teeTimeShiftNeedsWarning(after),
  })
})

export const DELETE = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const admin = createAdminClient()
  const loaded = await loadForManage(admin, ctx, idFrom(req))
  if (!loaded.ok) return loaded.error

  const reason = req.nextUrl.searchParams.get('reason')?.slice(0, 500) || null
  const { error } = await admin
    .from('events')
    .update({ status: 'cancelled', cancelled_reason: reason, changed_at: new Date().toISOString() })
    .eq('id', loaded.event.id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const { count } = await admin
    .from('event_registrations')
    .select('id', { count: 'exact', head: true })
    .eq('event_id', loaded.event.id)
    .neq('status', 'cancelled')
  void noticeCancelled(admin, loaded.event)
  return NextResponse.json({ cancelled: true, signed_up: count ?? 0 })
})
