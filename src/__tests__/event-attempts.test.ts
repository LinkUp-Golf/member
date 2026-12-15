import { describe, it, expect } from 'vitest'
import {
  attemptActivity,
  attemptLabel,
  authRefusalReason,
  calendarActionFromPath,
} from '@/lib/events/attempts'
import { activityForPath, activitySpec, isClientAction } from '@/lib/activity/areas'

// What a member tried on the community calendar is recorded with how it
// ended (2026-12-15: a member couldn't join a Dec 18 event and nothing
// recorded what he was told).

const ID = '6056197a-27a0-4463-aa36-aa5423f38bb1'
const EVENT = { venue: 'Aviara', event_date: '2026-12-18', tee_time: '12:17:00' }

describe('calendarActionFromPath', () => {
  it('reads the event and the action', () => {
    expect(calendarActionFromPath(`/api/calendar/${ID}/join`)).toEqual({ eventId: ID, action: 'join' })
    expect(calendarActionFromPath(`/api/calendar/${ID}/claim`)).toEqual({ eventId: ID, action: 'claim' })
    expect(calendarActionFromPath(`/api/calendar/${ID}/cancel/`)).toEqual({ eventId: ID, action: 'cancel' })
  })

  it('ignores every other route', () => {
    expect(calendarActionFromPath('/api/calendar')).toBeNull()
    expect(calendarActionFromPath(`/api/calendar/manage/${ID}`)).toBeNull()
    expect(calendarActionFromPath(`/api/calendar/${ID}/delete`)).toBeNull()
    expect(calendarActionFromPath('/api/calendar/not-an-id/join')).toBeNull()
    expect(calendarActionFromPath(`/api/events/${ID}/join`)).toBeNull()
  })
})

describe('attemptActivity', () => {
  it('names a refusal as one, whatever was tried', () => {
    for (const a of ['join', 'claim', 'cancel'] as const) {
      expect(attemptActivity(a, { ok: false, reason: 'x' })).toBe('event_action_refused')
    }
  })

  it('names what succeeded', () => {
    expect(attemptActivity('join', { ok: true, status: 'joined' })).toBe('event_joined')
    expect(attemptActivity('join', { ok: true, status: 'waitlisted' })).toBe('event_joined')
    expect(attemptActivity('claim', { ok: true, status: 'joined' })).toBe('event_slot_claimed')
    expect(attemptActivity('cancel', { ok: true, status: 'joined' })).toBe('event_cancelled')
  })
})

describe('attemptLabel', () => {
  it('says where, when and how it ended', () => {
    expect(attemptLabel(EVENT, 'join', { ok: true, status: 'joined' })).toBe('Aviara · Fri, Dec 18 · 12:17 pm · joined')
    expect(attemptLabel(EVENT, 'join', { ok: true, status: 'waitlisted' })).toBe('Aviara · Fri, Dec 18 · 12:17 pm · on the waitlist')
    expect(attemptLabel(EVENT, 'join', { ok: true, status: 'joined', late: true })).toBe(
      'Aviara · Fri, Dec 18 · 12:17 pm · late request, awaiting confirmation',
    )
    expect(attemptLabel(EVENT, 'claim', { ok: true, status: 'joined' })).toBe('Aviara · Fri, Dec 18 · 12:17 pm · took the slot')
    expect(attemptLabel(EVENT, 'cancel', { ok: true, status: 'joined' })).toBe('Aviara · Fri, Dec 18 · 12:17 pm · cancelled')
  })

  it('carries the reason a refusal gave', () => {
    expect(attemptLabel(EVENT, 'join', { ok: false, reason: 'This event has already happened.' })).toBe(
      'Aviara · Fri, Dec 18 · 12:17 pm · join refused: This event has already happened.',
    )
  })

  it('still says something when the event is gone', () => {
    expect(attemptLabel(null, 'join', { ok: false, reason: 'That event no longer exists.' })).toBe(
      'Unknown event · join refused: That event no longer exists.',
    )
  })
})

describe('authRefusalReason', () => {
  it('words the refusals made before the route runs', () => {
    expect(authRefusalReason('GHL_UNAVAILABLE')).toMatch(/GHL could not be reached/)
    expect(authRefusalReason('MEMBERSHIP_REVOKED')).toMatch(/not active/)
    expect(authRefusalReason('MEMBERSHIP_REQUIRED')).toMatch(/members only/)
    expect(authRefusalReason('SOMETHING_ELSE')).toBe('SOMETHING_ELSE')
  })
})

describe('the registry', () => {
  it('tracks /calendar as its own visit, apart from Book', () => {
    expect(activityForPath('/calendar')).toEqual({ action: 'event_calendar_viewed' })
    expect(activityForPath('/book')).toEqual({ action: 'calendar_viewed' })
    expect(isClientAction('event_calendar_viewed')).toBe(true)
  })

  it('lets only the server record attempts', () => {
    for (const a of ['event_joined', 'event_slot_claimed', 'event_cancelled', 'event_action_refused']) {
      expect(activitySpec(a)?.area).toBe('calendars')
      expect(activitySpec(a)?.kind).toBe('action')
      expect(isClientAction(a)).toBe(false)
    }
  })
})
