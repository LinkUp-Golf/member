// Moving old booking seats onto a community calendar event — shared by the
// Aviara CSV import and the copy of other rounds at the switch-over. Server-only.
//
// One sign-up per member; a non-member guest rides on their booker's sign-up
// (by name). The host seat becomes the event's host. Reminders a seat already
// had carry over, so none is sent twice. Members already signed up keep their
// sign-up. The booking rows are stamped with the event (bookings.event_id) so
// nothing reads them twice. No member is notified.

import type { createAdminClient } from '@/lib/supabase-server'
import { playingMemberId } from '@/lib/bookings/players'
import { logger } from '@/lib/logger'

type AdminClient = ReturnType<typeof createAdminClient>

export interface SeatRow {
  id: string
  booking_date: string
  tee_time: string | null
  member_id: string
  player_member_id: string | null
  guest_name: string | null
  playing_host: boolean | null
  created_at: string
  reminder_7d_sent: boolean | null
  reminder_3d_sent: boolean | null
  reminder_evening_sent: boolean | null
}

/** The columns a SeatRow needs, for .select(). */
export const SEAT_COLUMNS =
  'id, booking_date, tee_time, member_id, player_member_id, guest_name, playing_host, created_at, reminder_7d_sent, reminder_3d_sent, reminder_evening_sent'

/** Who held the host seat among these, if anyone. */
export function hostSeatMember(seats: readonly SeatRow[]): string | null {
  const s = seats.find(x => x.playing_host)
  return s ? playingMemberId(s) ?? s.member_id : null
}

/** Moves the seats onto the event. Returns the number of seats moved (0 on failure). */
export async function moveSeatsOntoEvent(admin: AdminClient, eventId: string, seats: readonly SeatRow[]): Promise<number> {
  const signups = new Map<string, { guests: string[]; joinedAt: string; r7: boolean; r3: boolean; rEve: boolean }>()
  for (const s of seats) {
    if (s.playing_host) continue
    const player = playingMemberId(s)
    const owner = player ?? s.member_id
    const entry = signups.get(owner) ?? { guests: [], joinedAt: s.created_at, r7: false, r3: false, rEve: false }
    entry.r7 ||= !!s.reminder_7d_sent
    entry.r3 ||= !!s.reminder_3d_sent
    entry.rEve ||= !!s.reminder_evening_sent
    if (!player && s.guest_name) entry.guests.push(s.guest_name)
    if (s.created_at < entry.joinedAt) entry.joinedAt = s.created_at
    signups.set(owner, entry)
  }

  const seatHost = hostSeatMember(seats)
  if (seatHost) await admin.from('events').update({ host_member_id: seatHost }).eq('id', eventId)
  const { data: hostRow } = await admin.from('events').select('host_member_id').eq('id', eventId).maybeSingle()
  const eventHost = (hostRow?.host_member_id as string | null) ?? null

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
      logger.error('calendar: moving seats failed', { action: 'calendar.move_seats', metadata: { event_id: eventId }, errorMessage: error.message })
      return 0
    }
  }
  await admin.from('bookings').update({ event_id: eventId }).in('id', seats.map(s => s.id))
  return seats.length
}
