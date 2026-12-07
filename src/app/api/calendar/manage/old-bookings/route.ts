export const dynamic = 'force-dynamic'

// POST /api/calendar/manage/old-bookings   { keys?: string[], link?: string[] }
//
// Rounds from today on that are in the old booking list but not on the
// calendar. Without `keys` it only previews. With them, each of those booked
// tee times has its missing players put on the matching event (within 7
// minutes), or on a new event where there's none. The booking rows are stamped
// with the event so reminders don't go twice. No member is notified. Admins only.
// `link` (booking ids the preview showed) only stamps those already on it.
//
// Rules: src/lib/events/old-bookings.ts.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { leadHosts, memberNames } from '@/lib/events/manage'
import { SEAT_COLUMNS } from '@/lib/events/move-seats'
import { planOldBookings, seatsToLink, type OldEvent, type OldReg, type OldSeat, type PlannedGroup } from '@/lib/events/old-bookings'
import { FOURSOME, effectiveTeeTime } from '@/lib/events/rules'
import { logger } from '@/lib/logger'
import type { AuthContext } from '@/lib/auth/types'

type Admin = ReturnType<typeof createAdminClient>

// Supabase returns at most this many; a cut-off list would read as "missing".
const MAX_ROWS = 1000

function rows<T>(res: { data: unknown; error: { message: string } | null }): T[] {
  if (res.error) throw new Error(res.error.message)
  const list = (res.data ?? []) as T[]
  if (list.length >= MAX_ROWS) throw new Error('Too many rows to check in one go.')
  return list
}

async function buildPlan(admin: Admin) {
  const today = todayAtVenue(AVIARA_TIMEZONE)
  const seats = rows<OldSeat>(await admin
    .from('bookings')
    .select(`${SEAT_COLUMNS}, course_id`)
    .is('event_id', null)
    .not('status', 'in', '("cancelled","waitlist")')
    // An invitation nobody answered isn't a sign-up (Greg, 2026-11-28).
    .or('invite_status.is.null,invite_status.neq.pending')
    .gte('booking_date', today))
  const dates = [...new Set(seats.map(s => s.booking_date))]
  const events = dates.length
    ? rows<OldEvent>(await admin
        .from('events')
        .select('id, course_id, event_date, tee_time, actual_tee_time, foursomes, host_member_id')
        .eq('status', 'scheduled')
        .in('event_date', dates))
    : []
  const regs: OldReg[] = []
  for (let i = 0; i < events.length; i += 50) {
    regs.push(...rows<OldReg>(await admin
      .from('event_registrations')
      .select('id, event_id, member_id, guests, guest_names, status')
      .in('event_id', events.slice(i, i + 50).map(e => e.id))))
  }
  return { groups: planOldBookings(seats, events, regs), events }
}

async function apply(admin: Admin, g: PlannedGroup, adminId: string): Promise<number> {
  const missing = g.seats.filter(s => s.state === 'missing')
  let eventId = g.eventId
  let hostId: string | null = null
  if (eventId) {
    const { data } = await admin.from('events').select('host_member_id, status').eq('id', eventId).maybeSingle()
    if (data?.status !== 'scheduled') throw new Error('The event changed in the meantime.')
    hostId = (data.host_member_id as string | null) ?? null
  } else if (missing.length) {
    const { data: venue } = await admin.from('courses').select('cost_per_player').eq('id', g.course_id).maybeSingle()
    hostId = missing.find(s => s.seat.playing_host)?.owner ?? (await leadHosts(admin)).get(g.course_id) ?? null
    const players = missing.filter(s => s.owner !== hostId || s.guest !== null).length + (hostId ? 1 : 0)
    const { data, error } = await admin
      .from('events')
      .insert({
        course_id: g.course_id,
        event_date: g.date,
        tee_time: `${g.tee_time}:00`,
        foursomes: Math.max(1, Math.ceil(players / FOURSOME)),
        price: venue?.cost_per_player ?? null,
        host_member_id: hostId,
        confirmed_with_course: false,
        created_by: adminId,
      })
      .select('id')
      .single()
    if (error) throw new Error(error.message)
    eventId = data.id as string
  }
  if (!eventId) return 0

  for (const owner of new Set(missing.map(s => s.owner))) {
    const mine = missing.filter(s => s.owner === owner)
    const guests = mine.filter(s => s.guest !== null).map(s => s.guest as string)
    const self = mine.find(s => s.guest === null)
    // Read now: another of their old tee times may just have been added to it.
    const { data: existing, error: readError } = await admin
      .from('event_registrations')
      .select('id, guests, guest_names')
      .eq('event_id', eventId)
      .eq('member_id', owner)
      .eq('status', 'joined')
      .maybeSingle()
    if (readError) throw new Error(readError.message)
    if (existing && guests.length) {
      const names = [...((existing.guest_names ?? []) as string[]), ...guests]
      const { error } = await admin.from('event_registrations').update({ guests: existing.guests + guests.length, guest_names: names }).eq('id', existing.id)
      if (error) throw new Error(error.message)
    } else if (!existing && self && owner !== hostId) {
      const { error } = await admin.from('event_registrations').insert({
        event_id: eventId,
        member_id: owner,
        guests: guests.length,
        guest_names: guests,
        status: 'joined',
        joined_at: self.seat.created_at,
        reminder_7d_sent: !!self.seat.reminder_7d_sent,
        reminder_3d_sent: !!self.seat.reminder_3d_sent,
        reminder_evening_sent: !!self.seat.reminder_evening_sent,
      })
      if (error) throw new Error(error.message)
    }
  }
  // Those added, and those already there under another tee time.
  for (const s of g.seats) {
    const at = s.state === 'missing' ? eventId : s.state === 'on' && !s.waiting ? s.eventId : null
    if (!at) continue
    const { error } = await admin.from('bookings').update({ event_id: at }).eq('id', s.seat.id)
    if (error) throw new Error(error.message)
  }
  return missing.length
}

export const POST = withAdminAuth(async (req: NextRequest, ctx: AuthContext) => {
  const body = (await req.json().catch(() => ({}))) as { keys?: unknown; link?: unknown }
  const keys = Array.isArray(body.keys) ? new Set(body.keys.filter((k): k is string => typeof k === 'string')) : null
  const admin = createAdminClient()
  try {
    const { groups, events } = await buildPlan(admin)

    if (Array.isArray(body.link)) {
      let linked = 0
      for (const s of seatsToLink(groups)) {
        if (!body.link.includes(s.seat.id)) continue
        const { data, error } = await admin.from('bookings').update({ event_id: s.eventId }).eq('id', s.seat.id).is('event_id', null).select('id')
        if (error) throw new Error(error.message)
        linked += data?.length ?? 0
      }
      return NextResponse.json({ linked })
    }

    if (keys) {
      let added = 0
      const failed: string[] = []
      for (const g of groups) {
        if (!keys.has(g.key)) continue
        try {
          added += await apply(admin, g, ctx.memberId)
        } catch (err) {
          failed.push(`${g.date} ${g.tee_time}`)
          logger.error('old bookings: could not add', { action: 'calendar.old_bookings', errorMessage: err instanceof Error ? err.message : String(err) })
        }
      }
      return NextResponse.json({ added, failed })
    }

    const ids = [...new Set(groups.flatMap(g => g.seats.flatMap(s => [s.owner, s.seat.member_id])))]
    const names = new Map<string, string>()
    for (let i = 0; i < ids.length; i += 100) (await memberNames(admin, ids.slice(i, i + 100))).forEach((v, k) => names.set(k, v))
    const { data: courses } = await admin.from('courses').select('id, name').in('id', [...new Set(groups.map(g => g.course_id))])
    const courseName = new Map((courses ?? []).map(c => [c.id as string, c.name as string]))
    const { data: synced } = await admin.from('courses').select('id').eq('tee_sheet_synced', true)
    const syncedIds = new Set((synced ?? []).map(c => c.id as string))
    const eventTime = new Map(events.map(e => [e.id, effectiveTeeTime(e)]))
    const nameOf = (s: (typeof groups)[number]['seats'][number]) =>
      s.guest === null ? names.get(s.owner) ?? 'Member' : `${s.guest} (guest of ${names.get(s.owner) ?? 'a member'})`
    return NextResponse.json({
      checked: groups.length,
      link: seatsToLink(groups).map(s => ({
        id: s.seat.id,
        name: nameOf(s),
        venue: courseName.get(s.seat.course_id) ?? '',
        date: s.seat.booking_date,
        old_time: s.seat.tee_time,
        calendar_time: eventTime.get(s.eventId ?? '') ?? null,
      })),
      groups: groups
        .filter(g => g.seats.some(s => s.state !== 'on' || s.waiting))
        .map(g => ({
          key: g.key,
          venue: courseName.get(g.course_id) ?? '',
          at_synced_venue: syncedIds.has(g.course_id),
          date: g.date,
          tee_time: g.tee_time,
          new_event: !g.eventId,
          after: g.after,
          slots: g.slots,
          seats: g.seats.map(s => ({
            name: nameOf(s),
            state: s.waiting ? 'waiting' : s.state,
          })),
        })),
    })
  } catch (err) {
    logger.error('old bookings: failed', { action: 'calendar.old_bookings', errorMessage: err instanceof Error ? err.message : String(err) })
    return NextResponse.json({ error: 'Could not check the old bookings.' }, { status: 500 })
  }
})
