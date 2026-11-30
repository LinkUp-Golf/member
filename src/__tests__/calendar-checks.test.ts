// Admin → Calendar's checks: who hosts at the Captain venue, and old bookings
// that never reached the calendar.

import { describe, expect, it } from 'vitest'
import { planCaptainHosts, type HostEvent, type HostReg } from '@/lib/events/captain-hosts'
import { planOldBookings, seatsToLink, type OldEvent, type OldReg, type OldSeat } from '@/lib/events/old-bookings'

const event = (over: Partial<HostEvent & OldEvent> = {}): HostEvent & OldEvent => ({
  id: 'e1', course_id: 'av', event_date: '2026-12-04', tee_time: '12:00:00', actual_tee_time: null, foursomes: 1, host_member_id: null, ...over,
})

describe('who hosts', () => {
  const captains = new Map([['av', 'greg']])
  const reg = (member_id: string, over: Partial<HostReg> = {}): HostReg => ({ event_id: 'e1', member_id, guests: 0, status: 'joined', ...over })
  const notes = (events: HostEvent[], regs: HostReg[] = []) => planCaptainHosts(events, regs, captains).map(p => [p.id, p.note])

  it('suggests the Captain where there is no host and a slot free', () => {
    expect(notes([event()], [reg('a'), reg('b')])).toEqual([['e1', null]])
  })
  it('leaves his own events, and other venues, alone', () => {
    expect(notes([event({ host_member_id: 'greg' }), event({ id: 'x', course_id: 'other' })])).toEqual([])
  })
  it('does not suggest replacing somebody, or going over', () => {
    expect(notes([event({ host_member_id: 'jim' })])).toEqual([['e1', 'other_host']])
    expect(notes([event()], ['a', 'b', 'c', 'd'].map(m => reg(m)))).toEqual([['e1', 'full']])
  })
  it('costs no slot where he is already signed up', () => {
    expect(notes([event()], ['a', 'b', 'c', 'greg'].map(m => reg(m)))).toEqual([['e1', null]])
  })
  it('suggests one slot a day, the first', () => {
    const later = event({ id: 'e2', tee_time: '12:25:00' })
    expect(notes([later, event()])).toEqual([['e1', null], ['e2', 'second_slot']])
    expect(notes([event(), later], [reg('greg'), reg('greg', { event_id: 'e2' })])).toEqual([['e1', null], ['e2', null]])
  })
  it('refuses where he brought guests, who would stop being counted', () => {
    expect(notes([event()], [reg('greg', { guests: 2 })])).toEqual([['e1', 'guests']])
  })
})

describe('old bookings', () => {
  const seat = (id: string, over: Partial<OldSeat> = {}): OldSeat => ({
    id, course_id: 'av', booking_date: '2026-12-04', tee_time: '12:00:00', member_id: id, player_member_id: null, guest_name: null,
    playing_host: null, created_at: '2026-11-01', reminder_7d_sent: false, reminder_3d_sent: false, reminder_evening_sent: false, ...over,
  })
  const reg = (member_id: string, over: Partial<OldReg> = {}): OldReg => ({ id: `r-${member_id}`, event_id: 'e1', member_id, guests: 0, guest_names: [], status: 'joined', ...over })
  const states = (seats: OldSeat[], events: OldEvent[], regs: OldReg[] = []) =>
    planOldBookings(seats, events, regs).map(g => [g.eventId, ...g.seats.map(s => s.state)])

  it('puts a missing player on the event within 7 minutes', () => {
    expect(states([seat('a')], [event({ tee_time: '12:07:00' })])).toEqual([['e1', 'missing']])
    expect(states([seat('a')], [event({ tee_time: '12:08:00' })])).toEqual([[null, 'missing']])
  })
  it('finds someone anywhere that day, waiting or hosting included', () => {
    const other = event({ id: 'e2', tee_time: '13:00:00', host_member_id: 'h' })
    expect(states([seat('a'), seat('w'), seat('h')], [event(), other], [reg('a', { event_id: 'e2' }), reg('w', { status: 'waitlisted' })])).toEqual([['e1', 'on', 'on', 'on']])
  })
  it('links those playing on the calendar, but not those only waiting', () => {
    const groups = planOldBookings([seat('a'), seat('w'), seat('m')], [event()], [reg('a'), reg('w', { status: 'waitlisted' })])
    expect(seatsToLink(groups).map(s => [s.seat.id, s.eventId])).toEqual([['a', 'e1']])
  })
  it('goes by the slot they have over another they wait for', () => {
    const groups = planOldBookings([seat('a')], [event(), event({ id: 'e2', tee_time: '13:00:00' })], [reg('a', { status: 'waitlisted' }), reg('a', { event_id: 'e2' })])
    expect(seatsToLink(groups).map(s => s.eventId)).toEqual(['e2'])
  })
  it('not on another day or venue', () => {
    expect(states([seat('a')], [event(), event({ id: 'e2', course_id: 'other' })], [reg('a', { event_id: 'e2' })])).toEqual([['e1', 'missing']])
  })
  it('never puts back someone who cancelled', () => {
    expect(states([seat('a')], [event()], [reg('a', { status: 'cancelled' })])).toEqual([['e1', 'cancelled']])
  })
  it('carries a guest with their booker, found by name if already there', () => {
    const guest = seat('g', { member_id: 'a', guest_name: 'Sam Lee' })
    expect(states([seat('a'), guest], [event()])).toEqual([['e1', 'missing', 'missing']])
    expect(states([seat('a'), guest], [event()], [reg('a')])).toEqual([['e1', 'on', 'missing']])
    expect(states([seat('a'), guest], [event()], [reg('a', { guests: 1, guest_names: ['sam  lee'] })])).toEqual([['e1', 'on', 'on']])
  })
  it('leaves to hand a guest with no booker playing, or the host’s', () => {
    const guest = seat('g', { member_id: 'a', guest_name: 'Sam Lee' })
    expect(states([guest], [event()])).toEqual([['e1', 'manual']])
    expect(states([seat('a'), guest], [event({ host_member_id: 'a' })])).toEqual([['e1', 'on', 'manual']])
  })
  it('counts the slots afterwards', () => {
    const [g] = planOldBookings([seat('a')], [event({ host_member_id: 'h' })], [reg('b'), reg('c'), reg('d')])
    expect([g?.after, g?.slots]).toEqual([5, 4])
  })
})
