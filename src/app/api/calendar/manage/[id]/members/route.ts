export const dynamic = 'force-dynamic'

// An admin's (or the event's manager's) own hand on who plays (Greg,
// 2026-11-29): putting a member onto an event, moving someone across from an
// old booking, swapping one member for another.
//
// GET    /api/calendar/manage/[id]/members
//   → { players: [...signed up, waitlisted], members: [...active members to pick from] }
// POST   /api/calendar/manage/[id]/members  { member_id, guest_names? }
//   Signs the member up — straight in, past the booking window, the join-only
//   window and a full event (the person adding them has decided). The member
//   gets the usual "You're in" notice. Nobody on the waitlist is told.
// PATCH  /api/calendar/manage/[id]/members  { member_id, decision: 'confirm' | 'decline' }
//   Answers a late request (a slot taken less than 72 hours out, held as
//   awaiting_confirmation). Confirm keeps them in; decline cancels it free.
//   The member is emailed and pushed either way. The waitlist isn't told.
// PATCH  ... { member_id, decision, guests: true }
//   Answers the same way for the guests past the event's number
//   (src/lib/events/guests.ts). The event's host may answer this one too.
//   A decline keeps the member in and offers the guests' slots to the waitlist.
// DELETE /api/calendar/manage/[id]/members?member_id=
//   Takes the member off. No fee, and nobody is notified — not the member (the
//   admin tells them) and not the waitlist (so a swap doesn't set off a race
//   for the slot, as Greg asked).
//
// Every one of these tells the event's host away from a synced venue (Aviara), who
// books the club themselves (noticeRosterChanged), unless the host made it.
// At a synced venue the tee sheet sync picks it up (src/lib/tee-sheet).
//
// Who may: canManagePlayers (admins). A Host
// sees who's playing on their own screen and asks an admin for changes.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { loadActor } from '@/lib/communities/actor'
import { canEditEvent, canManagePlayers } from '@/lib/communities/permissions'
import { validateUUID } from '@/lib/validation'
import { nameOrEmail } from '@/lib/utils'
import { noticeGuestsAnswered, noticeJoined, noticeRequestAnswered, noticeRosterChanged, noticeSlotOpen } from '@/lib/events/notify'
import { answerGuestRequest, answerLateRequest, EVENT_ACTION_MESSAGES, loadEventForJoin } from '@/lib/events/join'
import { openSlots, type EventRow } from '@/lib/events/rules'
import type { AuthContext } from '@/lib/auth/types'

type Admin = ReturnType<typeof createAdminClient>

function eventIdFrom(req: NextRequest): string {
  const segs = req.nextUrl.pathname.split('/').filter(Boolean)
  return segs.at(-2) ?? ''
}

async function authorise(admin: Admin, ctx: AuthContext, eventId: string, guestAnswer = false) {
  if (!validateUUID(eventId, 'id').valid) return { ok: false as const, res: NextResponse.json({ error: 'Unknown event' }, { status: 404 }) }
  const { data: event } = await admin.from('events').select('*').eq('id', eventId).maybeSingle()
  if (!event) return { ok: false as const, res: NextResponse.json({ error: 'That event no longer exists.' }, { status: 404 }) }
  const { data: venue } = await admin.from('courses').select('id, community_id').eq('id', event.course_id).maybeSingle()
  const actor = await loadActor(admin, ctx.memberId, ctx.isAdmin)
  const allowed = !!venue && (guestAnswer ? canEditEvent(actor, venue, event as EventRow) : canManagePlayers(actor))
  if (!allowed) {
    return { ok: false as const, res: NextResponse.json({ error: 'You can’t manage this event.' }, { status: 403 }) }
  }
  return { ok: true as const, event: event as EventRow }
}

const label = (m: { first_name?: string | null; last_name?: string | null; email?: string | null }) =>
  nameOrEmail(`${m.first_name ?? ''} ${m.last_name ?? ''}`, m.email) || 'Member'

export const GET = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const admin = createAdminClient()
  const auth = await authorise(admin, ctx, eventIdFrom(req))
  if (!auth.ok) return auth.res

  // The member who signed up, named by its foreign key: event_registrations
  // also points at members through cancelled_by, and an unnamed embed is
  // refused as ambiguous — which read as "nobody signed up".
  const [{ data: regs, error: regsError }, { data: members }] = await Promise.all([
    admin
      .from('event_registrations')
      .select('member_id, guests, guest_names, status, joined_at, awaiting_confirmation, member:members!event_registrations_member_id_fkey(first_name, last_name, email)')
      .eq('event_id', auth.event.id)
      .neq('status', 'cancelled')
      .order('joined_at'),
    admin.from('members').select('id, first_name, last_name, email').eq('membership_status', 'active').order('first_name'),
  ])

  if (regsError) return NextResponse.json({ error: 'Could not load the players' }, { status: 500 })

  return NextResponse.json({
    players: ((regs ?? []) as unknown as { member_id: string; guests: number; guest_names: string[]; status: string; awaiting_confirmation: boolean; member: { first_name: string | null; last_name: string | null; email: string | null } | null }[])
      .map(r => ({ member_id: r.member_id, name: r.member ? label(r.member) : 'Member', guests: r.guests, guest_names: r.guest_names, status: r.status, awaiting_confirmation: !!r.awaiting_confirmation })),
    members: (members ?? []).map(m => ({ id: m.id as string, name: label(m) })).sort((a, b) => a.name.localeCompare(b.name)),
  })
})

export const POST = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const admin = createAdminClient()
  const auth = await authorise(admin, ctx, eventIdFrom(req))
  if (!auth.ok) return auth.res
  if (auth.event.status !== 'scheduled') return NextResponse.json({ error: 'This event was cancelled.' }, { status: 409 })

  const body = (await req.json().catch(() => ({}))) as { member_id?: unknown; guest_names?: unknown }
  const memberId = typeof body.member_id === 'string' ? body.member_id : ''
  if (!validateUUID(memberId, 'member_id').valid) return NextResponse.json({ error: 'Pick a member.' }, { status: 400 })
  if (memberId === auth.event.host_member_id) return NextResponse.json({ error: 'That member is hosting this event.' }, { status: 409 })
  const guestNames = Array.isArray(body.guest_names)
    ? body.guest_names.filter((n): n is string => typeof n === 'string' && !!n.trim()).map(n => n.trim().slice(0, 80))
    : []

  const { data: existing } = await admin
    .from('event_registrations')
    .select('id, status')
    .eq('event_id', auth.event.id)
    .eq('member_id', memberId)
    .neq('status', 'cancelled')
    .maybeSingle()

  if (existing?.status === 'joined') return NextResponse.json({ error: 'That member is already signed up.' }, { status: 409 })
  const { data: saved, error } = existing
    // Off the waitlist and in.
    ? await admin.from('event_registrations').update({ status: 'joined', awaiting_confirmation: false, joined_at: new Date().toISOString(), guests: guestNames.length, guest_names: guestNames }).eq('id', existing.id).select('id').single()
    : await admin.from('event_registrations').insert({ event_id: auth.event.id, member_id: memberId, guests: guestNames.length, guest_names: guestNames, status: 'joined' }).select('id').single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  void noticeJoined(admin, auth.event, memberId)
  if (saved) void noticeRosterChanged(admin, auth.event, saved.id as string, 'joined', ctx.memberId)
  return NextResponse.json({ added: true })
})

export const PATCH = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const admin = createAdminClient()
  const body = (await req.json().catch(() => ({}))) as { member_id?: unknown; decision?: unknown; guests?: unknown }
  const auth = await authorise(admin, ctx, eventIdFrom(req), body.guests === true)
  if (!auth.ok) return auth.res

  const memberId = typeof body.member_id === 'string' ? body.member_id : ''
  if (!validateUUID(memberId, 'member_id').valid) return NextResponse.json({ error: 'Pick a member.' }, { status: 400 })
  const decision = body.decision === 'confirm' || body.decision === 'decline' ? body.decision : null
  if (!decision) return NextResponse.json({ error: 'Confirm or decline?' }, { status: 400 })

  if (body.guests === true) {
    const answered = await answerGuestRequest(admin, { eventId: auth.event.id, memberId, decision })
    if (!answered.ok) return NextResponse.json({ error: EVENT_ACTION_MESSAGES[answered.error] }, { status: 409 })
    void noticeGuestsAnswered(admin, auth.event, memberId, answered.value.guests, decision)
    if (decision === 'decline') {
      const loaded = await loadEventForJoin(admin, auth.event.id)
      if (loaded) void noticeSlotOpen(admin, loaded.event, openSlots(loaded.event, loaded.registrations))
    }
    return NextResponse.json({ [decision === 'confirm' ? 'confirmed' : 'declined']: true })
  }

  const result = await answerLateRequest(admin, { eventId: auth.event.id, memberId, decision, answeredBy: ctx.memberId })
  if (!result.ok) return NextResponse.json({ error: EVENT_ACTION_MESSAGES[result.error] }, { status: 409 })

  void noticeRequestAnswered(admin, auth.event, memberId, decision)
  void noticeRosterChanged(admin, auth.event, result.value.id, decision === 'confirm' ? 'joined' : 'cancelled', ctx.memberId)
  return NextResponse.json({ [decision === 'confirm' ? 'confirmed' : 'declined']: true })
})

export const DELETE = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const admin = createAdminClient()
  const auth = await authorise(admin, ctx, eventIdFrom(req))
  if (!auth.ok) return auth.res

  const memberId = req.nextUrl.searchParams.get('member_id') ?? ''
  if (!validateUUID(memberId, 'member_id').valid) return NextResponse.json({ error: 'Pick a member.' }, { status: 400 })

  const { data: existing } = await admin
    .from('event_registrations')
    .select('status')
    .eq('event_id', auth.event.id)
    .eq('member_id', memberId)
    .neq('status', 'cancelled')
    .maybeSingle()
  const { data, error } = await admin
    .from('event_registrations')
    .update({ status: 'cancelled', cancelled_at: new Date().toISOString(), cancelled_by: ctx.memberId })
    .eq('event_id', auth.event.id)
    .eq('member_id', memberId)
    .neq('status', 'cancelled')
    .select('id')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const removed = data?.[0]
  if (!removed) return NextResponse.json({ error: 'That member isn’t signed up.' }, { status: 404 })

  // Someone on the waitlist held no slot, so the host has nothing to change.
  if (existing?.status === 'joined') void noticeRosterChanged(admin, auth.event, removed.id as string, 'cancelled', ctx.memberId)
  return NextResponse.json({ removed: true })
})
