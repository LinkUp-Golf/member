// The community calendar's rules for one event: its slots, who may join, the
// waitlist, guests, cancelling, and what changed. Pure, so it's tested.
//
// Agreed with Greg (2026-11-28):
//   * Members join events posted on the calendar; they never start their own.
//   * An event has one or more foursomes. The host takes the first slot; a
//     public course has no host and no host slot. The UI says "slot".
//   * Grey = tentative (not yet confirmed with the course), still bookable;
//     blue = confirmed. The actual tee time may differ from the posted one;
//     more than 30 minutes is allowed, with a warning.
//   * Guests only in events with 2 or more foursomes.
//   * Full → waitlist. When a slot opens, everyone waiting is told at once and
//     the first to claim it gets it.
//   * Members may join from today up to the venue's booking window ahead
//     (Aviara 60 days). (Until 2026-11-29 an event nobody had joined closed 3
//     days out; Greg replaced that with late requests, below.)
//   * A slot taken less than 72 hours before the tee time is a late request
//     (isLateRequest): the club has already been told how many to hold, so the
//     slot is held but awaits an admin's confirm or decline.
//   * Cancelling is free while the event is tentative, while a late request
//     awaits confirmation, and for anyone who joined before its last change;
//     otherwise the cancellation policy applies.
//   * A change to date, time or price is called out in the notice members get.
//
// Schema: events, event_registrations (20261128000004).

import { daysUntil } from '@/lib/bookings/lead-time'
import { venueInstant } from '@/lib/bookings/reminders'

export const FOURSOME = 4

/** A shift between posted and actual tee time beyond this is warned about. */
export const TEE_TIME_SHIFT_WARNING_MINUTES = 30

/**
 * A slot taken less than this many hours before the tee time is a late
 * request, held until an admin confirms it. The same 72 hours as the club's
 * slot-release email (DEFAULT_NOTICE_HOURS): after it the club may have let
 * the open slots go.
 */
export const LATE_REQUEST_HOURS = 72

export type EventStatus = 'scheduled' | 'cancelled' | 'completed'
export type RegistrationStatus = 'joined' | 'waitlisted' | 'cancelled'

export interface EventRow {
  id: string
  course_id: string
  event_date: string
  tee_time: string
  actual_tee_time: string | null
  foursomes: number
  price: number | null
  host_member_id: string | null
  confirmed_with_course: boolean
  status: EventStatus
  changed_at: string | null
}

export interface RegistrationRow {
  id: string
  event_id: string
  member_id: string
  guests: number
  status: RegistrationStatus
  joined_at: string
  /** A late request not yet confirmed or declined (20261129000001). */
  awaiting_confirmation?: boolean
}

// ---- Slots ------------------------------------------------------------------

export function totalSlots(event: Pick<EventRow, 'foursomes'>): number {
  return Math.max(1, event.foursomes) * FOURSOME
}

/** Slots taken: the host's, plus each member who joined and their guests. */
export function takenSlots(
  event: Pick<EventRow, 'host_member_id'>,
  registrations: readonly Pick<RegistrationRow, 'member_id' | 'guests' | 'status'>[],
): number {
  const joined = registrations
    .filter(r => r.status === 'joined' && r.member_id !== event.host_member_id)
    .reduce((n, r) => n + 1 + Math.max(0, r.guests), 0)
  return (event.host_member_id ? 1 : 0) + joined
}

export function openSlots(
  event: Pick<EventRow, 'foursomes' | 'host_member_id'>,
  registrations: readonly Pick<RegistrationRow, 'member_id' | 'guests' | 'status'>[],
): number {
  return Math.max(0, totalSlots(event) - takenSlots(event, registrations))
}

export function guestsAllowed(event: Pick<EventRow, 'foursomes'>): boolean {
  return event.foursomes >= 2
}

// ---- How it looks -----------------------------------------------------------

export type EventTone = 'confirmed' | 'tentative'

/** Blue when confirmed with the course, grey while tentative. */
export function eventTone(event: Pick<EventRow, 'confirmed_with_course'>): EventTone {
  return event.confirmed_with_course ? 'confirmed' : 'tentative'
}

/** The tee time to show: the club's actual one once known, else as posted. */
export function effectiveTeeTime(event: Pick<EventRow, 'tee_time' | 'actual_tee_time'>): string {
  return event.actual_tee_time ?? event.tee_time
}

function minutesOf(time: string): number {
  const [h = '0', m = '0'] = time.split(':')
  return Number(h) * 60 + Number(m)
}

/** Minutes between posted and actual tee time (0 when no actual time yet). */
export function teeTimeShiftMinutes(event: Pick<EventRow, 'tee_time' | 'actual_tee_time'>): number {
  if (!event.actual_tee_time) return 0
  return Math.abs(minutesOf(event.actual_tee_time) - minutesOf(event.tee_time))
}

/** Allowed, but the person confirming is warned. */
export function teeTimeShiftNeedsWarning(event: Pick<EventRow, 'tee_time' | 'actual_tee_time'>): boolean {
  return teeTimeShiftMinutes(event) > TEE_TIME_SHIFT_WARNING_MINUTES
}

// ---- Joining ----------------------------------------------------------------

export type JoinRefusal =
  | 'not_scheduled'
  | 'past'
  | 'not_open_yet'
  | 'is_host'
  | 'already_joined'
  | 'guests_not_allowed'
  | 'too_many_guests'

export type JoinDecision =
  | { ok: true; status: 'joined' | 'waitlisted' }
  | { ok: false; reason: JoinRefusal }

export const JOIN_REFUSAL_MESSAGES: Record<JoinRefusal, string> = {
  not_scheduled: 'This event is no longer running.',
  past: 'This event has already happened.',
  not_open_yet: 'This event isn’t open for sign-ups yet.',
  is_host: 'You’re hosting this event, so your slot is already held.',
  already_joined: 'You’re already signed up for this event.',
  guests_not_allowed: 'Guests can join only events with more than one foursome.',
  too_many_guests: 'That’s more guests than this venue allows per member.',
}

/**
 * Whether a member may join, and whether they get a slot or a waitlist place.
 * `today` is the venue's date (todayAtVenue).
 */
export function joinDecision(input: {
  event: EventRow
  registrations: readonly RegistrationRow[]
  memberId: string
  guests: number
  today: string
  bookingWindowDays: number
  /** The venue's per-member guest limit (courses.max_non_member_guests). */
  maxGuests: number
  /**
   * With both, a tee time earlier today counts as past. Joining is open on
   * the day itself now, so this is what stops a sign-up after the round.
   */
  timezone?: string
  now?: Date
}): JoinDecision {
  const { event, registrations, memberId, guests, today } = input
  if (event.status !== 'scheduled') return { ok: false, reason: 'not_scheduled' }

  const days = daysUntil(event.event_date, today)
  if (days < 0) return { ok: false, reason: 'past' }
  if (input.timezone && input.now) {
    const tee = venueInstant(event.event_date, effectiveTeeTime(event), input.timezone)
    if (tee.getTime() <= input.now.getTime()) return { ok: false, reason: 'past' }
  }
  if (days > input.bookingWindowDays) return { ok: false, reason: 'not_open_yet' }

  if (event.host_member_id === memberId) return { ok: false, reason: 'is_host' }
  if (registrations.some(r => r.member_id === memberId && r.status !== 'cancelled')) {
    return { ok: false, reason: 'already_joined' }
  }

  if (guests > 0) {
    if (!guestsAllowed(event)) return { ok: false, reason: 'guests_not_allowed' }
    if (guests > input.maxGuests) return { ok: false, reason: 'too_many_guests' }
  }

  const fits = openSlots(event, registrations) >= 1 + guests
  return { ok: true, status: fits ? 'joined' : 'waitlisted' }
}

/**
 * Whether taking a slot now is a late request: less than LATE_REQUEST_HOURS
 * before the tee time members see, at the venue.
 */
export function isLateRequest(
  event: Pick<EventRow, 'event_date' | 'tee_time' | 'actual_tee_time'>,
  timezone: string,
  now: Date = new Date(),
): boolean {
  const tee = venueInstant(event.event_date, effectiveTeeTime(event), timezone)
  return tee.getTime() - now.getTime() < LATE_REQUEST_HOURS * 3_600_000
}

/** What a member is told when their late request is in (Greg's wording). */
export const LATE_REQUEST_MESSAGE =
  'Member bookings made less than 72 hours in advance are tentative. We will change the status of this booking to either confirmed or cancelled after confirming availability with the club. You will receive an automated email notification when confirmed.'

// ---- Waitlist ---------------------------------------------------------------

/**
 * Who to tell when slots open: everyone waiting, at once (Greg: first come,
 * first served). Nobody when nothing is open.
 */
export function waitlistToNotify(
  event: EventRow,
  registrations: readonly RegistrationRow[],
): string[] {
  if (event.status !== 'scheduled' || openSlots(event, registrations) === 0) return []
  return registrations.filter(r => r.status === 'waitlisted').map(r => r.member_id)
}

/** Whether a waitlisted member's claim can be honoured right now. */
export function canClaimFromWaitlist(
  event: EventRow,
  registrations: readonly RegistrationRow[],
  memberId: string,
): boolean {
  const mine = registrations.find(r => r.member_id === memberId && r.status === 'waitlisted')
  if (!mine || event.status !== 'scheduled') return false
  return openSlots(event, registrations) >= 1 + mine.guests
}

// ---- Cancelling -------------------------------------------------------------

export type CancelTerms = 'free_tentative' | 'free_changed' | 'policy'

/**
 * Free while tentative; free for a member who joined before the event's last
 * change; otherwise the cancellation policy's tiers apply
 * (src/lib/cancellation/policy.ts), which are themselves free from 2 days out.
 */
export function cancelTerms(
  event: Pick<EventRow, 'confirmed_with_course' | 'changed_at'>,
  registration: Pick<RegistrationRow, 'joined_at' | 'status' | 'awaiting_confirmation'>,
): CancelTerms {
  if (registration.status === 'waitlisted') return 'free_tentative'
  if (registration.awaiting_confirmation) return 'free_tentative'
  if (!event.confirmed_with_course) return 'free_tentative'
  if (event.changed_at && Date.parse(registration.joined_at) < Date.parse(event.changed_at)) return 'free_changed'
  return 'policy'
}

// ---- What changed -----------------------------------------------------------

export type ChangedField = 'date' | 'tee_time' | 'price' | 'venue' | 'host' | 'foursomes'

export interface EventChange {
  field: ChangedField
  from: string | number | null
  to: string | number | null
}

type Comparable = Pick<
  EventRow,
  'event_date' | 'tee_time' | 'actual_tee_time' | 'price' | 'course_id' | 'host_member_id' | 'foursomes'
>

/**
 * What a member who joined needs to hear about. Date, tee time and price are
 * the ones Greg named; venue and host are told too. The tee time compared is
 * the one members see (actual once known).
 */
export function eventChanges(before: Comparable, after: Comparable): EventChange[] {
  const out: EventChange[] = []
  const push = (field: ChangedField, from: string | number | null, to: string | number | null) => {
    if (from !== to) out.push({ field, from, to })
  }
  push('date', before.event_date, after.event_date)
  push('tee_time', effectiveTeeTime(before).slice(0, 5), effectiveTeeTime(after).slice(0, 5))
  push('price', before.price === null ? null : Number(before.price), after.price === null ? null : Number(after.price))
  push('venue', before.course_id, after.course_id)
  push('host', before.host_member_id, after.host_member_id)
  push('foursomes', before.foursomes, after.foursomes)
  return out
}

/** The changes that let members who'd joined cancel free (all but foursomes). */
export function isMaterialChange(changes: readonly EventChange[]): boolean {
  return changes.some(c => c.field !== 'foursomes')
}

// ---- Unconfirmed warning ----------------------------------------------------

/**
 * Whether to warn the host (and, at the Captain venue, the Captain) that the
 * event still isn't confirmed with the course: from `warningDays` out until the
 * day itself, once.
 */
export function unconfirmedWarningDue(
  event: Pick<EventRow, 'event_date' | 'confirmed_with_course' | 'status'> & { unconfirmed_warning_sent: boolean },
  warningDays: number,
  today: string,
): boolean {
  if (event.status !== 'scheduled' || event.confirmed_with_course || event.unconfirmed_warning_sent) return false
  const days = daysUntil(event.event_date, today)
  return days >= 0 && days <= warningDays
}
