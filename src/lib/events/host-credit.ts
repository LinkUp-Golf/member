// When a host earns credit for a calendar event, and what their photo needs.
// Pure, so it's tested.
//
// Agreed with Greg (2026-11-30):
//   * A host sends a photo of the group after the event; an admin pays the
//     credit ($150, HOST_EVENT_GUEST_RATE_USD, unless changed) or turns it down.
//   * The Captain's own events at the Captain venue earn nothing.
//   * One credit per host, venue and day, however many events or foursomes.
//   * At least one member besides the host must be playing.
//   * The reminder goes 5 hours after the tee time, once.
//
// An old round copied onto the calendar earns on one side only: whichever has
// the photo. Schema: event_host_proofs (20261130000002).

import { venueInstant } from '@/lib/bookings/reminders'
import { effectiveTeeTime } from './rules'

export const PHOTO_REMINDER_HOURS = 5
/** A reminder this late is stale, and isn't sent. */
export const PHOTO_REMINDER_LATEST_HOURS = 24
/** How far back a host's events are offered for a photo. */
export const PHOTO_LOOKBACK_DAYS = 60

export interface PhotoEvent {
  event_date: string
  tee_time: string
  actual_tee_time: string | null
  status: string
}

export type ProofStatus = 'pending' | 'approved' | 'declined'

export type PhotoState =
  | 'cancelled'
  | 'not_yet'
  | 'captain'
  | 'no_players'
  /** Another of their events there that day has the photo. */
  | 'same_day'
  /** The old round it was copied from has the photo. */
  | 'old_round'
  | 'open'
  | ProofStatus

export interface PhotoFacts {
  event: PhotoEvent
  timezone: string
  now: Date
  /** Hosted by the Captain at the Captain venue. */
  captainsOwn: boolean
  /** Members playing besides the host; late requests not yet confirmed don't count. */
  players: number
  proof: ProofStatus | null
  sameDayProof: boolean
  oldRoundProof: boolean
}

function teeTime(event: PhotoEvent, timezone: string): Date {
  return venueInstant(event.event_date, effectiveTeeTime(event), timezone)
}

export function photoState(f: PhotoFacts): PhotoState {
  // Paid or being looked at stays so, whatever is changed on the event after.
  if (f.proof === 'approved' || f.proof === 'pending') return f.proof
  if (f.event.status === 'cancelled') return 'cancelled'
  if (f.now < teeTime(f.event, f.timezone)) return 'not_yet'
  if (f.captainsOwn) return 'captain'
  if (f.oldRoundProof) return 'old_round'
  if (f.sameDayProof) return 'same_day'
  if (f.players < 1) return 'no_players'
  return f.proof ?? 'open'
}

/** Sending, replacing or sending again. */
export function canSendPhoto(state: PhotoState): boolean {
  return state === 'open' || state === 'pending' || state === 'declined'
}

/** Whether the reminder goes out now: from 5 hours after the tee time, never days late. */
export function photoReminderDue(event: PhotoEvent, timezone: string, now: Date): boolean {
  const hours = (now.getTime() - teeTime(event, timezone).getTime()) / 36e5
  return hours >= PHOTO_REMINDER_HOURS && hours < PHOTO_REMINDER_LATEST_HOURS
}

export const PHOTO_REFUSALS: Partial<Record<PhotoState, string>> = {
  cancelled: 'This event was cancelled.',
  not_yet: 'You can send a photo once the event has teed off.',
  captain: 'The Captain’s own events here don’t earn credit.',
  old_round: 'This event’s photo was sent from Past rounds.',
  same_day: 'You’ve already sent a photo for that day at this venue.',
  no_players: 'No members played in this event, so it can’t earn credit.',
  approved: 'The credit for this event has been paid.',
}
