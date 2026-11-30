// Rounds still ahead in the old booking list (Past bookings): who on them isn't
// on the calendar, and where they'd go. Pure, so it's tested. The route is
// /api/calendar/manage/old-bookings.
//
// Greg (2026-11-30): anything on Past bookings from today on that isn't on the
// calendar should be added to it. Each person is looked for on the whole day at
// that venue, since they may have been put on another of its tee times by hand.
// Nobody who cancelled on the calendar is put back.

import { playingMemberId } from '@/lib/bookings/players'
import { matchBookings } from './import'
import type { SeatRow } from './move-seats'
import { effectiveTeeTime, takenSlots, totalSlots } from './rules'

export type SeatState = 'on' | 'cancelled' | 'missing' | 'manual'

export interface OldEvent {
  id: string
  course_id: string
  event_date: string
  tee_time: string
  actual_tee_time: string | null
  foursomes: number
  host_member_id: string | null
}

export interface OldReg {
  id: string
  event_id: string
  member_id: string
  guests: number
  guest_names: string[]
  status: 'joined' | 'waitlisted' | 'cancelled'
}

export type OldSeat = SeatRow & { course_id: string }

export interface PlannedSeat {
  seat: OldSeat
  /** Whose sign-up it is: the player, or a guest's booker. */
  owner: string
  guest: string | null
  state: SeatState
  /** For 'on' and 'cancelled': the event they're on. */
  eventId: string | null
  /** 'on' the event's waitlist only, so not playing: never linked to it. */
  waiting: boolean
}

export interface PlannedGroup {
  key: string
  course_id: string
  date: string
  tee_time: string
  seats: PlannedSeat[]
  /** The event the missing would join; null = a new event at this time. */
  eventId: string | null
  /** Slots taken there afterwards, and how many it holds (0 = new event). */
  after: number
  slots: number
}

const plain = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ')

/** Seats on the calendar but not linked to it, whose players would be reminded twice. */
export function seatsToLink(groups: readonly PlannedGroup[]): PlannedSeat[] {
  return groups.flatMap(g => g.seats.filter(s => s.state === 'on' && !!s.eventId && !s.waiting))
}

export function planOldBookings(seats: readonly OldSeat[], events: readonly OldEvent[], regs: readonly OldReg[]): PlannedGroup[] {
  const groups = new Map<string, OldSeat[]>()
  for (const s of seats) {
    if (!s.tee_time) continue
    const key = `${s.course_id} ${s.booking_date} ${s.tee_time.slice(0, 5)}`
    groups.set(key, [...(groups.get(key) ?? []), s])
  }

  return [...groups.entries()].sort(([a], [b]) => a.split(' ').slice(1).join(' ').localeCompare(b.split(' ').slice(1).join(' '))).map(([key, list]) => {
    const first = list[0] as OldSeat
    const teeTime = (first.tee_time ?? '').slice(0, 5)
    const day = events.filter(e => e.course_id === first.course_id && e.event_date === first.booking_date)
    const dayIds = new Set(day.map(e => e.id))
    const dayRegs = regs.filter(r => dayIds.has(r.event_id))
    const [match] = matchBookings(
      day.map(e => ({ date: e.event_date, teeTime: effectiveTeeTime(e), foursomes: e.foursomes })),
      [{ key, date: first.booking_date, teeTime, players: list.length }],
    )
    const target = match && match.importedIndex !== null ? day[match.importedIndex] ?? null : null

    const planned = list.map((seat): PlannedSeat => {
      const player = playingMemberId(seat)
      const owner = player ?? seat.member_id
      const guest = player ? null : seat.guest_name ?? 'Guest'
      const at = (state: SeatState, eventId: string | null = null, waiting = false) => ({ seat, owner, guest, state, eventId, waiting })
      if (guest === null) {
        const hosting = day.find(e => e.host_member_id === owner)
        if (hosting) return at('on', hosting.id)
        const mine = dayRegs.filter(r => r.member_id === owner && r.status !== 'cancelled')
        const live = mine.find(r => r.status === 'joined') ?? mine[0]
        if (live) return at('on', live.event_id, live.status === 'waitlisted')
        const gone = dayRegs.find(r => r.member_id === owner)
        if (gone) return at('cancelled', gone.event_id)
        return at('missing')
      }
      const has = (r: OldReg) => r.guest_names.some(g => plain(g) === plain(guest))
      const live = dayRegs.find(r => r.status === 'joined' && has(r))
      if (live) return at('on', live.event_id)
      const gone = dayRegs.find(r => r.status === 'cancelled' && r.member_id === owner)
      if (gone && !dayRegs.some(r => r.member_id === owner && r.status !== 'cancelled')) return at('cancelled', gone.event_id)
      return at('missing')
    })
    // A guest rides on their booker's sign-up at that event. Without one, or
    // where the booker is the host (whose guests aren't counted), it's by hand.
    const joining = new Set(planned.filter(p => p.guest === null && p.state === 'missing' && !p.seat.playing_host).map(p => p.owner))
    for (const p of planned) {
      if (p.state !== 'missing') continue
      if (p.seat.playing_host && target?.host_member_id) {
        p.state = 'on'
        p.eventId = target.id
      } else if (p.guest !== null && !joining.has(p.owner)
        && !(target && dayRegs.some(r => r.event_id === target.id && r.member_id === p.owner && r.status === 'joined' && target.host_member_id !== p.owner))) p.state = 'manual'
    }

    const adding = planned.filter(p => p.state === 'missing').length
    const targetRegs = target ? dayRegs.filter(r => r.event_id === target.id) : []
    return {
      key,
      course_id: first.course_id,
      date: first.booking_date,
      tee_time: teeTime,
      seats: planned,
      eventId: target?.id ?? null,
      after: target ? takenSlots(target, targetRegs) + adding : adding,
      slots: target ? totalSlots(target) : 0,
    }
  })
}
