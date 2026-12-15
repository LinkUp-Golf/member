// What a member tried on the community calendar, and how it ended, as one
// activity row (2026-12-15). Zakk Cohodes reported the app wouldn't let him
// join a Dec 18 Aviara event; nothing recorded his attempt or what he was
// told, so there was no way to say why. Now every join, claim and cancel is
// recorded — taken, waitlisted, held as a late request, or refused with the
// reason the member saw — and shows on Admin → Analytics' activity feed as
// "Aviara · Fri, Dec 18 · 12:17 pm · join refused: <reason>".
//
// Pure: the route and withAuth decide, src/lib/events/attempt-log.ts writes.

import { formatInTimeZone } from 'date-fns-tz'
import { formatTeeTime } from '@/lib/utils'
import type { ActivityAction } from '@/lib/activity/areas'

export type EventAttemptAction = 'join' | 'claim' | 'cancel'

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}'
const ACTION_PATH = new RegExp(`^/api/calendar/(${UUID})/(join|claim|cancel)/?$`, 'i')

/** `/api/calendar/<id>/join` → the event and the action; anything else null. */
export function calendarActionFromPath(pathname: string): { eventId: string; action: EventAttemptAction } | null {
  const [, eventId, action] = ACTION_PATH.exec(pathname) ?? []
  if (!eventId || !action) return null
  return { eventId: eventId.toLowerCase(), action: action.toLowerCase() as EventAttemptAction }
}

/**
 * Refusals that happen before the calendar route runs (withAuth), worded for
 * the admin reading the feed. The member saw the app's own error for these.
 */
export const AUTH_REFUSAL_REASONS: Record<string, string> = {
  GHL_UNAVAILABLE: 'GHL could not be reached to check the membership',
  MEMBERSHIP_REVOKED: 'GHL says the membership is not active',
  MEMBERSHIP_REQUIRED: 'members only (a guest or former member)',
  FORMER_MEMBER_CHECK_FAILED: 'the former-member check could not be read',
}

export function authRefusalReason(code: string): string {
  return AUTH_REFUSAL_REASONS[code] ?? code
}

export interface AttemptEvent {
  venue: string | null
  event_date: string
  tee_time: string
}

export type AttemptOutcome =
  | { ok: true; status: 'joined' | 'waitlisted'; late?: boolean }
  | { ok: false; reason: string }

/** The activity row's action for how an attempt ended. */
export function attemptActivity(action: EventAttemptAction, outcome: AttemptOutcome): ActivityAction {
  if (!outcome.ok) return 'event_action_refused'
  if (action === 'cancel') return 'event_cancelled'
  if (action === 'claim') return 'event_slot_claimed'
  return 'event_joined'
}

/** "Aviara · Fri, Dec 18 · 12:17 pm", then how it ended. */
export function attemptLabel(event: AttemptEvent | null, action: EventAttemptAction, outcome: AttemptOutcome): string {
  const where = event
    ? [
        event.venue || 'Event',
        formatInTimeZone(new Date(`${event.event_date}T00:00:00Z`), 'UTC', 'EEE, MMM d'),
        formatTeeTime(event.tee_time),
      ].join(' · ')
    : 'Unknown event'
  return `${where} · ${attemptOutcomeText(action, outcome)}`
}

function attemptOutcomeText(action: EventAttemptAction, outcome: AttemptOutcome): string {
  if (!outcome.ok) return `${action} refused: ${outcome.reason}`
  if (action === 'cancel') return 'cancelled'
  if (outcome.status === 'waitlisted') return 'on the waitlist'
  if (outcome.late) return 'late request, awaiting confirmation'
  return action === 'claim' ? 'took the slot' : 'joined'
}
