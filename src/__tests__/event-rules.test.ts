import { describe, it, expect } from 'vitest'
import {
  canClaimFromWaitlist,
  cancelTerms,
  effectiveTeeTime,
  eventChanges,
  eventTone,
  isLateRequest,
  isMaterialChange,
  joinDecision,
  openSlots,
  takenSlots,
  teeTimeShiftNeedsWarning,
  totalSlots,
  unconfirmedWarningDue,
  waitlistToNotify,
  type EventRow,
  type RegistrationRow,
} from '@/lib/events/rules'

const TODAY = '2027-01-10'

function event(over: Partial<EventRow> = {}): EventRow {
  return {
    id: 'e1',
    course_id: 'aviara',
    event_date: '2027-01-20',
    tee_time: '12:08:00',
    actual_tee_time: null,
    foursomes: 1,
    price: 150,
    host_member_id: 'greg',
    confirmed_with_course: false,
    status: 'scheduled',
    changed_at: null,
    ...over,
  }
}

let n = 0
function reg(member_id: string, over: Partial<RegistrationRow> = {}): RegistrationRow {
  return { id: `r${n++}`, event_id: 'e1', member_id, guests: 0, status: 'joined', joined_at: '2027-01-01T00:00:00Z', ...over }
}

const join = (e: EventRow, regs: RegistrationRow[], memberId = 'm', guests = 0, today = TODAY) =>
  joinDecision({ event: e, registrations: regs, memberId, guests, today, bookingWindowDays: 60, maxGuests: 2 })

describe('slots', () => {
  it('a foursome with a host has three open', () => {
    expect(totalSlots(event())).toBe(4)
    expect(openSlots(event(), [])).toBe(3)
  })

  it('a public course (no host) has all four open', () => {
    expect(openSlots(event({ host_member_id: null }), [])).toBe(4)
  })

  it('counts members and their guests, not waitlisted or cancelled ones', () => {
    const e = event({ foursomes: 2 })
    const regs = [reg('a', { guests: 1 }), reg('b'), reg('c', { status: 'waitlisted' }), reg('d', { status: 'cancelled' })]
    expect(takenSlots(e, regs)).toBe(4) // host + a + guest + b
    expect(openSlots(e, regs)).toBe(4)
  })

  it('does not count the host twice if they also signed up', () => {
    expect(takenSlots(event(), [reg('greg')])).toBe(1)
  })
})

describe('how it looks', () => {
  it('is grey until confirmed, then blue', () => {
    expect(eventTone(event())).toBe('tentative')
    expect(eventTone(event({ confirmed_with_course: true }))).toBe('confirmed')
  })

  it('shows the actual tee time once known, and warns beyond 30 minutes', () => {
    expect(effectiveTeeTime(event({ actual_tee_time: '12:30:00' }))).toBe('12:30:00')
    expect(teeTimeShiftNeedsWarning(event({ actual_tee_time: '12:38:00' }))).toBe(false)
    expect(teeTimeShiftNeedsWarning(event({ actual_tee_time: '12:39:00' }))).toBe(true)
    expect(teeTimeShiftNeedsWarning(event({ actual_tee_time: '11:30:00' }))).toBe(true)
  })
})

describe('joining', () => {
  it('gives a slot while one is open, and the waitlist once full', () => {
    expect(join(event(), [])).toEqual({ ok: true, status: 'joined' })
    expect(join(event(), [reg('a'), reg('b'), reg('c')])).toEqual({ ok: true, status: 'waitlisted' })
  })

  it('lets a tentative (grey) event be joined', () => {
    expect(join(event({ confirmed_with_course: false }), []).ok).toBe(true)
  })

  it('opens only within the booking window', () => {
    expect(join(event({ event_date: '2027-03-11' }), [])).toEqual({ ok: true, status: 'joined' }) // 60 days
    expect(join(event({ event_date: '2027-03-12' }), [])).toEqual({ ok: false, reason: 'not_open_yet' })
    expect(join(event({ event_date: '2027-01-09' }), [])).toEqual({ ok: false, reason: 'past' })
  })

  it('is open from today, even for an event nobody has joined (no 3-day closing since 2026-11-29)', () => {
    expect(join(event({ event_date: '2027-01-12' }), [])).toEqual({ ok: true, status: 'joined' })
    expect(join(event({ event_date: TODAY }), [])).toEqual({ ok: true, status: 'joined' })
  })

  it('treats a tee time earlier today as past, when it knows the time', () => {
    const e = event({ event_date: TODAY, tee_time: '12:08:00' })
    const at = (iso: string) =>
      joinDecision({ event: e, registrations: [], memberId: 'm', guests: 0, today: TODAY, bookingWindowDays: 60, maxGuests: 2, timezone: 'America/Los_Angeles', now: new Date(iso) })
    expect(at('2027-01-10T19:00:00Z')).toEqual({ ok: true, status: 'joined' }) // 11:00 AM Pacific
    expect(at('2027-01-10T20:08:00Z')).toEqual({ ok: false, reason: 'past' }) // 12:08 PM Pacific
  })

  it('refuses the host, a second sign-up, and a cancelled event', () => {
    expect(join(event(), [], 'greg')).toEqual({ ok: false, reason: 'is_host' })
    expect(join(event(), [reg('m')])).toEqual({ ok: false, reason: 'already_joined' })
    expect(join(event(), [reg('m', { status: 'cancelled' })]).ok).toBe(true)
    expect(join(event({ status: 'cancelled' }), [])).toEqual({ ok: false, reason: 'not_scheduled' })
  })

  it('takes guests up to the number given, and none when it is 0 (who may is event-guests.test.ts)', () => {
    expect(joinDecision({ event: event(), registrations: [], memberId: 'm', guests: 1, today: TODAY, bookingWindowDays: 60, maxGuests: 0 })).toEqual({ ok: false, reason: 'guests_not_allowed' })
    expect(join(event({ foursomes: 2 }), [], 'm', 1)).toEqual({ ok: true, status: 'joined' })
    expect(join(event({ foursomes: 2 }), [], 'm', 3)).toEqual({ ok: false, reason: 'too_many_guests' })
  })

  it('waitlists a member whose guests would not fit', () => {
    const e = event({ foursomes: 2 })
    const regs = ['a', 'b', 'c', 'd', 'e'].map(id => reg(id)) // host + 5 = 6 of 8
    expect(join(e, regs, 'm', 2)).toEqual({ ok: true, status: 'waitlisted' })
    expect(join(e, regs, 'm', 1)).toEqual({ ok: true, status: 'joined' })
  })
})

describe('late requests (under 72 hours out)', () => {
  const tz = 'America/Los_Angeles'
  // 2027-01-20 12:08 PM Pacific = 20:08 UTC.
  it('is a late request from 72 hours before the tee time, not before', () => {
    expect(isLateRequest(event(), tz, new Date('2027-01-17T20:07:00Z'))).toBe(false) // 72h 1m out
    expect(isLateRequest(event(), tz, new Date('2027-01-17T20:09:00Z'))).toBe(true) // 71h 59m out
    expect(isLateRequest(event(), tz, new Date('2027-01-20T10:00:00Z'))).toBe(true) // same day
  })

  it('counts from the actual tee time once the club has given one', () => {
    const later = event({ actual_tee_time: '14:08:00' }) // 22:08 UTC
    expect(isLateRequest(later, tz, new Date('2027-01-17T21:00:00Z'))).toBe(false)
  })

  it('cancels free while awaiting confirmation, even on a confirmed event', () => {
    const e = event({ confirmed_with_course: true })
    expect(cancelTerms(e, reg('a', { awaiting_confirmation: true }))).toBe('free_tentative')
    expect(cancelTerms(e, reg('a', { awaiting_confirmation: false }))).toBe('policy')
  })

  it('holds the slot while it awaits confirmation', () => {
    expect(openSlots(event(), [reg('a', { awaiting_confirmation: true })])).toBe(2)
  })
})

describe('waitlist', () => {
  const full = [reg('a'), reg('b'), reg('c')]
  const waiting = [reg('w1', { status: 'waitlisted' }), reg('w2', { status: 'waitlisted' })]

  it('tells nobody while full, and everyone waiting once a slot opens', () => {
    expect(waitlistToNotify(event(), [...full, ...waiting])).toEqual([])
    const opened = [full[0]!, full[1]!, { ...full[2]!, status: 'cancelled' as const }, ...waiting]
    expect(waitlistToNotify(event(), opened)).toEqual(['w1', 'w2'])
    expect(canClaimFromWaitlist(event(), opened, 'w2')).toBe(true)
    expect(canClaimFromWaitlist(event(), [...full, ...waiting], 'w2')).toBe(false)
  })
})

describe('cancelling', () => {
  it('is free while tentative', () => {
    expect(cancelTerms(event(), reg('a'))).toBe('free_tentative')
  })

  it('is free for a member who joined before the last change', () => {
    const e = event({ confirmed_with_course: true, changed_at: '2027-01-05T00:00:00Z' })
    expect(cancelTerms(e, reg('a', { joined_at: '2027-01-01T00:00:00Z' }))).toBe('free_changed')
    expect(cancelTerms(e, reg('a', { joined_at: '2027-01-06T00:00:00Z' }))).toBe('policy')
  })

  it('follows the policy once confirmed and unchanged', () => {
    expect(cancelTerms(event({ confirmed_with_course: true }), reg('a'))).toBe('policy')
  })
})

describe('what changed', () => {
  it('names date, tee time and price changes', () => {
    const before = event()
    const after = event({ event_date: '2027-01-21', actual_tee_time: '12:30:00', price: 175 })
    expect(eventChanges(before, after).map(c => c.field)).toEqual(['date', 'tee_time', 'price'])
    expect(isMaterialChange(eventChanges(before, after))).toBe(true)
  })

  it('reports nothing when nothing members see changed', () => {
    expect(eventChanges(event(), event({ actual_tee_time: '12:08:00' }))).toEqual([])
  })

  it('treats adding a foursome as not material', () => {
    const changes = eventChanges(event(), event({ foursomes: 2 }))
    expect(changes.map(c => c.field)).toEqual(['foursomes'])
    expect(isMaterialChange(changes)).toBe(false)
  })
})

describe('unconfirmed warning', () => {
  const e = { ...event(), unconfirmed_warning_sent: false }
  it('is due from the venue’s warning day until the event, once', () => {
    expect(unconfirmedWarningDue(e, 6, '2027-01-13')).toBe(false) // 7 days out
    expect(unconfirmedWarningDue(e, 6, '2027-01-14')).toBe(true)
    expect(unconfirmedWarningDue({ ...e, unconfirmed_warning_sent: true }, 6, '2027-01-14')).toBe(false)
    expect(unconfirmedWarningDue({ ...e, confirmed_with_course: true }, 6, '2027-01-14')).toBe(false)
    expect(unconfirmedWarningDue(e, 30, '2026-12-21')).toBe(true) // Aviara, 30 days
  })
})
