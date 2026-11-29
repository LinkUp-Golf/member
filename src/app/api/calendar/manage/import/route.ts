export const dynamic = 'force-dynamic'

// POST /api/calendar/manage/import
//   { course_id, csv, commit?: boolean }
//
// Aviara's booking table as CSV (Greg, 2026-11-28): each row an event at the
// club's exact tee time, confirmed with the course. Without `commit` it only
// previews. With it, it creates the events (skipping any already on the
// calendar) and moves the existing bookings onto them: each booked tee time to
// the nearest imported one the same day within 7 minutes. Every seat becomes a
// sign-up (non-member guests ride on their booker's sign-up), the host seat
// becomes the event's host, and the booking rows are stamped with the event
// (bookings.event_id) so nothing reads them twice. No member is notified
// (Greg). Bookings with nothing within 7 minutes are left as they are and
// listed; a tee time matched with more players than it holds gets the
// foursomes it needs, and is listed.
//
// Rules: src/lib/events/import.ts.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { loadActor } from '@/lib/communities/actor'
import { canManageEventsAt } from '@/lib/communities/permissions'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { playingMemberId } from '@/lib/bookings/players'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import {
  matchBookings,
  overflows,
  parseCsv,
  readTeeTimeRows,
  type BookedTeeTime,
  type ImportedTeeTime,
} from '@/lib/events/import'
import { FOURSOME } from '@/lib/events/rules'
import { logger } from '@/lib/logger'
import type { AuthContext } from '@/lib/auth/types'

interface SeatRow {
  id: string
  booking_date: string
  tee_time: string | null
  member_id: string
  player_member_id: string | null
  guest_name: string | null
  playing_host: boolean | null
  reminder_7d_sent: boolean | null
  reminder_3d_sent: boolean | null
  reminder_evening_sent: boolean | null
  created_at: string
}

const hhmmss = (t: string) => (t.length === 5 ? `${t}:00` : t.slice(0, 8))

export const POST = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const body = (await req.json().catch(() => ({}))) as { course_id?: string; csv?: string; commit?: boolean }
  if (typeof body.csv !== 'string' || !body.csv.trim()) return NextResponse.json({ error: 'Choose a CSV file.' }, { status: 400 })
  if (body.csv.length > 500_000) return NextResponse.json({ error: 'That file is too large.' }, { status: 400 })

  const admin = createAdminClient()
  const { data: venue } = await admin
    .from('courses')
    .select('id, name, community_id, timezone, playing_host_member_id')
    .eq('id', body.course_id ?? '')
    .maybeSingle()
  if (!venue) return NextResponse.json({ error: 'Pick a venue.' }, { status: 400 })
  const actor = await loadActor(admin, ctx.memberId, ctx.isAdmin)
  if (!canManageEventsAt(actor, venue)) return NextResponse.json({ error: 'You can’t post events at this venue.' }, { status: 403 })

  // ---- Read the file; keep today and later --------------------
  const today = todayAtVenue(venue.timezone || AVIARA_TIMEZONE)
  const read = readTeeTimeRows(parseCsv(body.csv))
  const past = read.teeTimes.filter(t => t.date < today)
  const rows = read.teeTimes.filter(t => t.date >= today)
  if (rows.length === 0) {
    return NextResponse.json({ error: 'No tee times from today on were found in that file.', unreadable: read.unreadable }, { status: 400 })
  }
  const first = rows[0]!.date
  const last = rows.at(-1)!.date

  // ---- What's already there -----------------------------------
  const [{ data: existingEvents }, { data: seatData }] = await Promise.all([
    admin.from('events').select('id, event_date, tee_time').eq('course_id', venue.id).eq('status', 'scheduled').gte('event_date', first).lte('event_date', last),
    admin
      .from('bookings')
      .select('id, booking_date, tee_time, member_id, player_member_id, guest_name, playing_host, created_at, reminder_7d_sent, reminder_3d_sent, reminder_evening_sent')
      .eq('course_id', venue.id)
      .is('event_id', null)
      .not('status', 'in', '("cancelled","waitlist")')
      .gte('booking_date', first)
      .lte('booking_date', last),
  ])
  const existingKey = new Map((existingEvents ?? []).map(e => [`${e.event_date} ${hhmmss(e.tee_time)}`, e.id as string]))
  const seats = (seatData ?? []) as SeatRow[]

  // Booked tee times (venue + date + stored time) and their seats.
  const groups = new Map<string, { booked: BookedTeeTime; seats: SeatRow[] }>()
  for (const s of seats) {
    if (!s.tee_time) continue
    const key = `${s.booking_date} ${hhmmss(s.tee_time)}`
    const g = groups.get(key) ?? { booked: { key, date: s.booking_date, teeTime: hhmmss(s.tee_time), players: 0 }, seats: [] }
    g.seats.push(s)
    g.booked.players++
    groups.set(key, g)
  }

  // Every tee time the bookings may land on: the file's rows plus events already there.
  const targets: (ImportedTeeTime & { existingId: string | null })[] = rows.map(r => ({
    ...r,
    existingId: existingKey.get(`${r.date} ${r.teeTime}`) ?? null,
  }))
  const matches = matchBookings(targets, [...groups.values()].map(g => g.booked))
  const over = overflows(targets, matches)

  const preview = {
    venue: venue.name,
    file_venues: read.venues,
    unreadable: read.unreadable,
    past_skipped: past.length,
    events: targets.map((t, i) => ({
      date: t.date,
      tee_time: t.teeTime,
      foursomes: Math.max(t.foursomes, Math.ceil((over.find(o => o.importedIndex === i)?.players ?? 0) / FOURSOME)),
      already_on_calendar: !!t.existingId,
      moved: matches
        .filter(m => m.importedIndex === i)
        .map(m => ({ from: m.booked.teeTime, players: m.booked.players, minutes_off: m.minutesOff })),
    })),
    unmatched: matches.filter(m => m.importedIndex === null).map(m => ({ date: m.booked.date, tee_time: m.booked.teeTime, players: m.booked.players })),
    overflows: over.map(o => ({ date: targets[o.importedIndex]!.date, tee_time: targets[o.importedIndex]!.teeTime, players: o.players, slots: o.slots })),
  }
  if (!body.commit) return NextResponse.json({ preview })

  // ---- Create the events -------------------------------------
  const now = new Date().toISOString()
  const toCreate = preview.events
    .map((e, i) => ({ e, i }))
    .filter(({ i }) => !targets[i]!.existingId)
  const eventIdByIndex = new Map<number, string>(
    targets.flatMap((t, i) => (t.existingId ? [[i, t.existingId] as [number, string]] : [])),
  )
  if (toCreate.length) {
    const { data: created, error } = await admin
      .from('events')
      .insert(toCreate.map(({ e }) => ({
        course_id: venue.id,
        event_date: e.date,
        tee_time: e.tee_time,
        foursomes: e.foursomes,
        host_member_id: venue.playing_host_member_id,
        confirmed_with_course: true,
        confirmed_at: now,
        confirmed_by: ctx.memberId,
        notes: null,
        created_by: ctx.memberId,
      })))
      .select('id, event_date, tee_time')
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    for (const c of created ?? []) {
      const i = targets.findIndex(t => t.date === c.event_date && t.teeTime === hhmmss(c.tee_time))
      if (i >= 0) eventIdByIndex.set(i, c.id)
    }
  }

  // ---- Move the bookings onto them ---------------------------
  let moved = 0
  for (const m of matches) {
    if (m.importedIndex === null) continue
    const eventId = eventIdByIndex.get(m.importedIndex)
    const group = groups.get(m.booked.key)
    if (!eventId || !group) continue

    // One sign-up per member; a non-member guest rides on their booker's.
    // Reminders a seat already had carry over, so none is sent twice.
    const signups = new Map<string, { guests: string[]; joinedAt: string; r7: boolean; r3: boolean; rEve: boolean }>()
    let hostId: string | null = null
    for (const s of group.seats) {
      const player = playingMemberId(s)
      if (s.playing_host) { hostId = player ?? s.member_id; continue }
      const owner = player ?? s.member_id
      const entry = signups.get(owner) ?? { guests: [], joinedAt: s.created_at, r7: false, r3: false, rEve: false }
      entry.r7 ||= !!s.reminder_7d_sent
      entry.r3 ||= !!s.reminder_3d_sent
      entry.rEve ||= !!s.reminder_evening_sent
      if (!player && s.guest_name) entry.guests.push(s.guest_name)
      if (s.created_at < entry.joinedAt) entry.joinedAt = s.created_at
      signups.set(owner, entry)
    }
    if (hostId) await admin.from('events').update({ host_member_id: hostId }).eq('id', eventId)
    const { data: hostRow } = await admin.from('events').select('host_member_id').eq('id', eventId).maybeSingle()
    const eventHost = (hostRow?.host_member_id as string | null) ?? null

    // Members already signed up (an earlier upload) keep their sign-up.
    const { data: already } = await admin
      .from('event_registrations')
      .select('member_id')
      .eq('event_id', eventId)
      .neq('status', 'cancelled')
    const signedUp = new Set((already ?? []).map(r => r.member_id as string))

    const records = [...signups.entries()]
      .filter(([memberId]) => memberId !== eventHost && !signedUp.has(memberId))
      .map(([memberId, v]) => ({
        event_id: eventId,
        member_id: memberId,
        guests: v.guests.length,
        guest_names: v.guests,
        status: 'joined',
        joined_at: v.joinedAt,
        reminder_7d_sent: v.r7,
        reminder_3d_sent: v.r3,
        reminder_evening_sent: v.rEve,
      }))
    if (records.length) {
      const { error } = await admin.from('event_registrations').insert(records)
      if (error) {
        logger.error('calendar import: sign-ups failed', { action: 'calendar.import', metadata: { event_id: eventId }, errorMessage: error.message })
        continue
      }
    }
    await admin.from('bookings').update({ event_id: eventId }).in('id', group.seats.map(s => s.id))
    moved += group.booked.players
  }

  logger.info('calendar import done', {
    action: 'calendar.import',
    metadata: { course_id: venue.id, created: toCreate.length, seats_moved: moved, unmatched: preview.unmatched.length },
  })
  return NextResponse.json({ preview, created: toCreate.length, seats_moved: moved })
})
