export const dynamic = 'force-dynamic'

// GET /api/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD
//
// The members' community calendar: scheduled events in the range, each with
// its venue, host, price, slots, who's playing (with their photos), the
// caller's own sign-up and what they may do (join, waitlist, claim, cancel and
// on what terms). Any signed-in member; every community is visible (the
// community filter is greyed out until there's a second one).
//
// Rules: src/lib/events/rules.ts.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { memberNames, memberPhotos } from '@/lib/events/manage'
import {
  cancelTerms,
  canClaimFromWaitlist,
  isLateRequest,
  joinDecision,
  openSlots,
  takenSlots,
  totalSlots,
  type EventRow,
  type RegistrationRow,
} from '@/lib/events/rules'
import { guestMonth, guestPolicy, guestsWithoutAsking, mostGuests } from '@/lib/events/guests'
import { guestsByMonth, guestVenue } from '@/lib/events/join'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { shortVenueName } from '@/lib/venues/short-name'
import { visibleEvents } from '@/lib/hosts/restrictions'
import { loadViewerRestrictions } from '@/lib/hosts/restrictions-store'
import type { AuthContext } from '@/lib/auth/types'

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export const GET = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const admin = createAdminClient()
  const today = todayAtVenue(AVIARA_TIMEZONE)
  const fromParam = req.nextUrl.searchParams.get('from') ?? ''
  const toParam = req.nextUrl.searchParams.get('to') ?? ''
  const from = DATE_RE.test(fromParam) && fromParam >= today ? fromParam : today
  const to = DATE_RE.test(toParam) ? toParam : new Date(Date.parse(`${from}T00:00:00Z`) + 90 * 864e5).toISOString().slice(0, 10)

  const { data: events, error } = await admin
    .from('events')
    .select('*')
    .eq('status', 'scheduled')
    .gte('event_date', from)
    .lte('event_date', to)
    .order('event_date')
    .order('tee_time')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  // A host's events are hidden from members they restricted (src/lib/hosts/restrictions.ts).
  const viewer = await loadViewerRestrictions(admin, ctx.memberId, ctx.isAdmin)
  const list = visibleEvents((events ?? []) as (EventRow & { notes: string | null })[], viewer)

  const courseIds = [...new Set(list.map(e => e.course_id))]
  const eventIds = list.map(e => e.id)
  const [{ data: courses }, { data: regs }] = await Promise.all([
    courseIds.length
      ? admin.from('courses').select('id, name, short_name, city, address, timezone, booking_window_days, allow_non_member_guests, tee_sheet_synced, community_id, booking_rules, community:communities!courses_community_id_fkey(slug)').in('id', courseIds)
      : Promise.resolve({ data: [] as Record<string, unknown>[] }),
    eventIds.length
      ? admin.from('event_registrations').select('id, event_id, member_id, guests, guests_requested, status, joined_at, awaiting_confirmation').in('event_id', eventIds).neq('status', 'cancelled')
      : Promise.resolve({ data: [] as RegistrationRow[] }),
  ])

  // This member's guests by month, for the one-a-month limit. Unreadable shows
  // the guest as free; joining reads it again and refuses if it still can't.
  const myGuests = await guestsByMonth(admin, ctx.memberId)

  const courseById = new Map((courses ?? []).map(c => [c.id as string, c]))
  const regsByEvent = new Map<string, RegistrationRow[]>()
  for (const r of (regs ?? []) as RegistrationRow[]) regsByEvent.set(r.event_id, [...(regsByEvent.get(r.event_id) ?? []), r])

  const people = new Set<string>()
  list.forEach(e => e.host_member_id && people.add(e.host_member_id))
  ;(regs ?? []).forEach(r => r.status === 'joined' && people.add(r.member_id as string))
  const [names, photos] = await Promise.all([memberNames(admin, [...people]), memberPhotos(admin, [...people])])

  return NextResponse.json({
    from,
    to,
    member_id: ctx.memberId,
    events: list.map(e => {
      const c = courseById.get(e.course_id) as Record<string, unknown> | undefined
      const timezone = (c?.timezone as string) || AVIARA_TIMEZONE
      const eventRegs = regsByEvent.get(e.id) ?? []
      const mine = eventRegs.find(r => r.member_id === ctx.memberId) ?? null
      const guests = guestPolicy(e, guestVenue(c))
      const maxGuests = mostGuests(guests)
      const decision = joinDecision({
        event: e,
        registrations: eventRegs,
        memberId: ctx.memberId,
        guests: 0,
        today: todayAtVenue(timezone),
        bookingWindowDays: (c?.booking_window_days as number) ?? 60,
        maxGuests,
        timezone,
        now: new Date(),
      })
      const players = [
        ...(e.host_member_id ? [{ id: e.host_member_id, name: names.get(e.host_member_id) ?? 'Member', avatar_url: photos.get(e.host_member_id) ?? null, host: true, guests: 0 }] : []),
        ...eventRegs
          .filter(r => r.status === 'joined' && r.member_id !== e.host_member_id)
          .map(r => ({ id: r.member_id, name: names.get(r.member_id) ?? 'Member', avatar_url: photos.get(r.member_id) ?? null, host: false, guests: r.guests, tentative: !!r.awaiting_confirmation })),
      ]
      return {
        id: e.id,
        event_date: e.event_date,
        tee_time: e.actual_tee_time ?? e.tee_time,
        posted_tee_time: e.tee_time,
        confirmed: e.confirmed_with_course,
        foursomes: e.foursomes,
        price: e.price,
        notes: e.notes,
        venue: { id: e.course_id, name: c?.name ?? '', short_name: shortVenueName((c?.name as string | undefined) ?? '', c?.short_name as string | null | undefined), city: c?.city ?? null, address: c?.address ?? null, community_id: c?.community_id ?? null, club_rules: (c?.booking_rules as string | null) ?? null },
        host_name: e.host_member_id ? names.get(e.host_member_id) ?? 'Member' : null,
        slots_total: totalSlots(e),
        slots_taken: takenSlots(e, eventRegs),
        slots_open: openSlots(e, eventRegs),
        waitlisted: eventRegs.filter(r => r.status === 'waitlisted').length,
        players,
        // max_guests is the most a member may name; past guests_free, the host
        // or an admin has to approve them (src/lib/events/guests.ts).
        max_guests: maxGuests,
        guests_free: guestsWithoutAsking(guests, eventRegs, ctx.memberId, myGuests?.get(guestMonth(e.event_date)) ?? 0),
        guest_used_this_month: (myGuests?.get(guestMonth(e.event_date)) ?? 0) > 0,
        mine: mine
          ? {
              registration_id: mine.id,
              status: mine.status,
              guests: mine.guests,
              guests_requested: mine.guests_requested ?? 0,
              awaiting_confirmation: !!mine.awaiting_confirmation,
              cancel_terms: cancelTerms(e, mine),
              can_claim: mine.status === 'waitlisted' && canClaimFromWaitlist(e, eventRegs, ctx.memberId),
            }
          : null,
        is_host: e.host_member_id === ctx.memberId,
        // Under 72 hours out, taking a slot (joining or claiming) is a late
        // request, held until an admin confirms it (rules.ts isLateRequest).
        late_request: isLateRequest(e, timezone),
        join: decision.ok
          ? { ok: true, status: decision.status }
          : { ok: false, reason: decision.reason },
      }
    }),
  })
})
