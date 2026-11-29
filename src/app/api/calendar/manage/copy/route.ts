export const dynamic = 'force-dynamic'

// POST /api/calendar/manage/copy   { commit?: boolean }
//
// The switch-over's copy of every round ahead that isn't at a Captain venue
// (Aviara comes from its CSV import instead), onto the community calendar.
// Admins only. Without `commit` it only previews.
//
// Greg (2026-11-28):
//   * Hosted rounds become events confirmed with the course, hosted by their
//     host, at their member price; their reservations become sign-ups.
//   * Booked tee times become events confirmed with the course. Host: whoever
//     held the host seat, else the venue's playing host, else the venue's one
//     approved host; none when there's no such person (a public course).
//   * An invitation nobody answered is not a sign-up.
//
// A booked tee time at the same venue, date and time as a hosted round joins
// that round's event. Hosted rounds with no tee time can't be placed and are
// listed. Copied rows are stamped (bookings.event_id, hosted_events.event_id)
// so a second run, the reminders and the open-slots email don't count them
// again. No member is notified.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { memberNames } from '@/lib/events/manage'
import { hostSeatMember, moveSeatsOntoEvent, SEAT_COLUMNS, type SeatRow } from '@/lib/events/move-seats'
import { FOURSOME } from '@/lib/events/rules'
import { logger } from '@/lib/logger'
import type { AuthContext } from '@/lib/auth/types'

const hhmmss = (t: string) => (t.length === 5 ? `${t}:00` : t.slice(0, 8))

interface Planned {
  key: string
  course_id: string
  venue: string
  date: string
  tee_time: string
  foursomes: number
  price: number | null
  host_member_id: string | null
  hosted_event_id: string | null
  hosted_regs: { member_id: string; created_at: string; r7: boolean; r3: boolean; rEve: boolean }[]
  seats: SeatRow[]
}

export const POST = withAdminAuth(async (req: NextRequest, ctx: AuthContext) => {
  const body = (await req.json().catch(() => ({}))) as { commit?: boolean }
  const admin = createAdminClient()
  const today = todayAtVenue(AVIARA_TIMEZONE)

  // ---- Venues: all but the Captain venues ----------------------
  const [{ data: courses }, { data: communities }] = await Promise.all([
    admin.from('courses').select('id, name, cost_per_player, playing_host_member_id'),
    admin.from('communities').select('captain_venue_id'),
  ])
  const captainVenues = new Set((communities ?? []).map(c => c.captain_venue_id).filter(Boolean))
  const venues = (courses ?? []).filter(c => !captainVenues.has(c.id))
  const venueById = new Map(venues.map(v => [v.id as string, v]))
  const venueIds = [...venueById.keys()]
  if (venueIds.length === 0) return NextResponse.json({ preview: { events: [], skipped: [] } })

  // ---- What's there ---------------------------------------------
  const [{ data: hosted }, { data: seatData }, { data: hostVenues }] = await Promise.all([
    admin
      .from('hosted_events')
      .select('id, course_id, event_date, tee_time, total_spots, member_guest_rate, hosts!inner(member_id)')
      .eq('status', 'upcoming')
      .is('event_id', null)
      .gte('event_date', today)
      .in('course_id', venueIds),
    admin
      .from('bookings')
      .select(`${SEAT_COLUMNS}, course_id`)
      .in('course_id', venueIds)
      .is('event_id', null)
      .not('status', 'in', '("cancelled","waitlist")')
      .or('invite_status.is.null,invite_status.neq.pending')
      .gte('booking_date', today),
    admin.from('host_venues').select('course_id, hosts!inner(member_id)').in('course_id', venueIds).eq('status', 'approved'),
  ])

  const hostedIds = (hosted ?? []).map(h => h.id as string)
  const { data: hostedRegs } = hostedIds.length
    ? await admin
        .from('hosted_event_registrations')
        .select('hosted_event_id, member_id, created_at, reminder_7d_sent, reminder_3d_sent, reminder_evening_sent')
        .in('hosted_event_id', hostedIds)
        .eq('status', 'reserved')
    : { data: [] }

  // A venue's one approved host, for booked tee times with nobody in the host seat.
  const approvedHosts = new Map<string, Set<string>>()
  for (const row of (hostVenues ?? []) as unknown as { course_id: string; hosts: { member_id: string } | { member_id: string }[] }[]) {
    const set = approvedHosts.get(row.course_id) ?? new Set<string>()
    ;(Array.isArray(row.hosts) ? row.hosts : [row.hosts]).forEach(h => set.add(h.member_id))
    approvedHosts.set(row.course_id, set)
  }
  const soleHost = (courseId: string) => {
    const set = approvedHosts.get(courseId)
    return set && set.size === 1 ? [...set][0]! : null
  }

  // ---- Plan ------------------------------------------------------
  const planned = new Map<string, Planned>()
  const skipped: { venue: string; date: string; reason: string }[] = []

  for (const h of (hosted ?? []) as unknown as {
    id: string; course_id: string; event_date: string; tee_time: string | null; total_spots: number
    member_guest_rate: number | null; hosts: { member_id: string } | { member_id: string }[]
  }[]) {
    const venue = venueById.get(h.course_id)
    if (!h.tee_time || !/^\d{1,2}:\d{2}/.test(h.tee_time)) {
      skipped.push({ venue: venue?.name ?? '', date: h.event_date, reason: 'Hosted round with no tee time' })
      continue
    }
    const host = Array.isArray(h.hosts) ? h.hosts[0]?.member_id : h.hosts.member_id
    const key = `${h.course_id} ${h.event_date} ${hhmmss(h.tee_time)}`
    planned.set(key, {
      key,
      course_id: h.course_id,
      venue: venue?.name ?? '',
      date: h.event_date,
      tee_time: hhmmss(h.tee_time),
      // The host's slot plus the spots offered.
      foursomes: Math.max(1, Math.ceil(((h.total_spots ?? 3) + 1) / FOURSOME)),
      price: h.member_guest_rate === null ? null : Number(h.member_guest_rate),
      host_member_id: host ?? null,
      hosted_event_id: h.id,
      hosted_regs: (hostedRegs ?? [])
        .filter(r => r.hosted_event_id === h.id)
        .map(r => ({ member_id: r.member_id, created_at: r.created_at, r7: !!r.reminder_7d_sent, r3: !!r.reminder_3d_sent, rEve: !!r.reminder_evening_sent })),
      seats: [],
    })
  }

  for (const s of (seatData ?? []) as unknown as (SeatRow & { course_id: string })[]) {
    if (!s.tee_time) continue
    const key = `${s.course_id} ${s.booking_date} ${hhmmss(s.tee_time)}`
    const venue = venueById.get(s.course_id)
    const p: Planned = planned.get(key) ?? {
      key,
      course_id: s.course_id,
      venue: venue?.name ?? '',
      date: s.booking_date,
      tee_time: hhmmss(s.tee_time),
      foursomes: 1,
      price: venue?.cost_per_player === null || venue?.cost_per_player === undefined ? null : Number(venue.cost_per_player),
      host_member_id: null,
      hosted_event_id: null,
      hosted_regs: [],
      seats: [],
    }
    p.seats.push(s)
    planned.set(key, p)
  }

  for (const p of planned.values()) {
    if (!p.hosted_event_id) {
      const venue = venueById.get(p.course_id)
      p.host_member_id = hostSeatMember(p.seats) ?? (venue?.playing_host_member_id as string | null) ?? soleHost(p.course_id)
    }
    const players = p.seats.length + p.hosted_regs.length + (p.host_member_id && !p.seats.some(x => x.playing_host) ? 1 : 0)
    p.foursomes = Math.max(p.foursomes, Math.ceil(players / FOURSOME))
  }

  const list = [...planned.values()].sort((a, b) => `${a.date} ${a.tee_time} ${a.venue}`.localeCompare(`${b.date} ${b.tee_time} ${b.venue}`))
  const names = await memberNames(admin, list.map(p => p.host_member_id).filter((x): x is string => !!x))
  const preview = {
    events: list.map(p => ({
      venue: p.venue,
      date: p.date,
      tee_time: p.tee_time,
      foursomes: p.foursomes,
      price: p.price,
      host: p.host_member_id ? names.get(p.host_member_id) ?? 'Member' : null,
      from: p.hosted_event_id ? 'Hosted round' : 'Booking',
      players: p.seats.filter(s => !s.playing_host).length + p.hosted_regs.length,
    })),
    skipped,
  }
  if (!body.commit) return NextResponse.json({ preview })

  // ---- Copy ------------------------------------------------------
  const now = new Date().toISOString()
  let created = 0
  let moved = 0
  for (const p of list) {
    const { data: event, error } = await admin
      .from('events')
      .insert({
        course_id: p.course_id,
        event_date: p.date,
        tee_time: p.tee_time,
        foursomes: p.foursomes,
        price: p.price,
        host_member_id: p.host_member_id,
        confirmed_with_course: true,
        confirmed_at: now,
        confirmed_by: ctx.memberId,
        created_by: ctx.memberId,
      })
      .select('id')
      .single()
    if (error || !event) {
      logger.error('calendar copy: event insert failed', { action: 'calendar.copy', metadata: { key: p.key }, errorMessage: error?.message })
      continue
    }
    created++

    if (p.hosted_regs.length) {
      const regs = p.hosted_regs.filter(r => r.member_id !== p.host_member_id)
      if (regs.length) {
        const { error: regError } = await admin.from('event_registrations').insert(regs.map(r => ({
          event_id: event.id,
          member_id: r.member_id,
          status: 'joined',
          joined_at: r.created_at,
          reminder_7d_sent: r.r7,
          reminder_3d_sent: r.r3,
          reminder_evening_sent: r.rEve,
        })))
        if (regError) logger.error('calendar copy: hosted sign-ups failed', { action: 'calendar.copy', metadata: { event_id: event.id }, errorMessage: regError.message })
        else moved += regs.length
      }
    }
    if (p.hosted_event_id) await admin.from('hosted_events').update({ event_id: event.id }).eq('id', p.hosted_event_id)
    if (p.seats.length) moved += await moveSeatsOntoEvent(admin, event.id, p.seats)
  }

  logger.info('calendar copy done', { action: 'calendar.copy', metadata: { created, moved, skipped: skipped.length } })
  return NextResponse.json({ preview, created, moved })
})
