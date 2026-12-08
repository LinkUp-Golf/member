// Server side of joining, claiming and cancelling an event: the rules in
// ./rules first, then the locking SQL functions (20261128000005) for the count.
// Server-only (service-role client), called from routes behind withAuth.
//
// Notifications (tentative notice, waitlist "a slot opened") are the caller's
// job; these return what the caller needs to decide them.

import type { createAdminClient } from '@/lib/supabase-server'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { maxNonMemberGuests } from '@/lib/bookings/guest-policy'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import {
  JOIN_REFUSAL_MESSAGES,
  isLateRequest,
  joinDecision,
  type EventRow,
  type JoinRefusal,
  type RegistrationRow,
} from './rules'

type AdminClient = ReturnType<typeof createAdminClient>

export type EventActionError =
  | JoinRefusal
  | 'event_not_found'
  | 'not_waitlisted'
  | 'slot_taken'
  | 'not_joined'
  | 'not_awaiting'
  | 'after_trial'
  | 'failed'

export const EVENT_ACTION_MESSAGES: Record<EventActionError, string> = {
  ...JOIN_REFUSAL_MESSAGES,
  event_not_found: 'That event no longer exists.',
  not_waitlisted: 'You’re not on the waitlist for this event.',
  slot_taken: 'Someone else took that slot first.',
  not_joined: 'You’re not signed up for this event.',
  not_awaiting: 'That request has already been answered.',
  after_trial: 'This event is after your free month ends. Become a member to join it.',
  failed: 'Something went wrong. Please try again.',
}

export type EventActionResult<T> = { ok: true; value: T } | { ok: false; error: EventActionError }

/** The SQL function's raised code, as one of ours. */
export function errorFromSql(message: string | undefined): EventActionError {
  const code = (message ?? '').trim().toUpperCase()
  if (code.startsWith('EVENT_NOT_FOUND')) return 'event_not_found'
  if (code.startsWith('NOT_SCHEDULED')) return 'not_scheduled'
  if (code.startsWith('ALREADY_JOINED')) return 'already_joined'
  if (code.startsWith('NOT_WAITLISTED')) return 'not_waitlisted'
  if (code.startsWith('SLOT_TAKEN')) return 'slot_taken'
  if (code.startsWith('NOT_JOINED')) return 'not_joined'
  return 'failed'
}

interface LoadedEvent {
  event: EventRow
  registrations: RegistrationRow[]
  venue: { timezone: string; booking_window_days: number; max_non_member_guests: number; allow_non_member_guests: boolean }
}

export async function loadEventForJoin(admin: AdminClient, eventId: string): Promise<LoadedEvent | null> {
  const { data: event } = await admin
    .from('events')
    .select('id, course_id, event_date, tee_time, actual_tee_time, foursomes, price, host_member_id, confirmed_with_course, status, changed_at')
    .eq('id', eventId)
    .maybeSingle()
  if (!event) return null

  const [{ data: course }, { data: regs }] = await Promise.all([
    admin
      .from('courses')
      .select('timezone, booking_window_days, max_non_member_guests, allow_non_member_guests')
      .eq('id', event.course_id)
      .maybeSingle(),
    admin
      .from('event_registrations')
      .select('id, event_id, member_id, guests, status, joined_at, awaiting_confirmation')
      .eq('event_id', eventId),
  ])

  return {
    event: event as EventRow,
    registrations: (regs ?? []) as RegistrationRow[],
    venue: {
      timezone: course?.timezone || AVIARA_TIMEZONE,
      booking_window_days: course?.booking_window_days ?? 60,
      allow_non_member_guests: !!course?.allow_non_member_guests,
      max_non_member_guests: maxNonMemberGuests(course ?? undefined),
    },
  }
}

/** Joins (or waitlists) a member. */
export async function joinEvent(
  admin: AdminClient,
  input: { eventId: string; memberId: string; guestNames?: string[]; now?: Date },
): Promise<EventActionResult<RegistrationRow>> {
  const loaded = await loadEventForJoin(admin, input.eventId)
  if (!loaded) return { ok: false, error: 'event_not_found' }

  const guestNames = (input.guestNames ?? []).map(n => n.trim()).filter(Boolean)
  const decision = joinDecision({
    event: loaded.event,
    registrations: loaded.registrations,
    memberId: input.memberId,
    guests: guestNames.length,
    today: todayAtVenue(loaded.venue.timezone, input.now),
    bookingWindowDays: loaded.venue.booking_window_days,
    // A venue that takes no non-member guests takes none at an event either.
    maxGuests: loaded.venue.allow_non_member_guests ? loaded.venue.max_non_member_guests : 0,
    timezone: loaded.venue.timezone,
    now: input.now ?? new Date(),
  })
  if (!decision.ok) return { ok: false, error: decision.reason }

  const { data, error } = await admin.rpc('join_event', {
    p_event_id: input.eventId,
    p_member_id: input.memberId,
    p_guests: guestNames.length,
    p_guest_names: guestNames,
  })
  if (error) return { ok: false, error: errorFromSql(error.message) }
  return markIfLate(admin, data as RegistrationRow, loaded, input.memberId, input.now)
}

/** A waitlisted member takes an open slot; first to claim wins. */
export async function claimEventSlot(
  admin: AdminClient,
  input: { eventId: string; memberId: string; now?: Date },
): Promise<EventActionResult<RegistrationRow>> {
  const loaded = await loadEventForJoin(admin, input.eventId)
  if (!loaded) return { ok: false, error: 'event_not_found' }
  const { data, error } = await admin.rpc('claim_event_slot', {
    p_event_id: input.eventId,
    p_member_id: input.memberId,
  })
  if (error) return { ok: false, error: errorFromSql(error.message) }
  return markIfLate(admin, data as RegistrationRow, loaded, input.memberId, input.now)
}

/**
 * A slot taken less than 72 hours out is a late request: held, but awaiting an
 * admin's confirm or decline (isLateRequest). A waitlist place isn't marked —
 * it becomes a request only if they claim a slot. If the mark can't be written
 * the slot is given back rather than left looking like an ordinary sign-up.
 */
async function markIfLate(
  admin: AdminClient,
  row: RegistrationRow,
  loaded: LoadedEvent,
  memberId: string,
  now?: Date,
): Promise<EventActionResult<RegistrationRow>> {
  if (row.status !== 'joined' || !isLateRequest(loaded.event, loaded.venue.timezone, now)) {
    return { ok: true, value: { ...row, awaiting_confirmation: false } }
  }
  const { error } = await admin.from('event_registrations').update({ awaiting_confirmation: true }).eq('id', row.id)
  if (error) {
    await admin.rpc('cancel_event_registration', { p_registration_id: row.id, p_cancelled_by: memberId })
    return { ok: false, error: 'failed' }
  }
  return { ok: true, value: { ...row, awaiting_confirmation: true } }
}

/**
 * An admin's answer to a late request. Confirm clears the flag; decline
 * cancels the registration (free — they were never confirmed). The caller
 * notifies the member. Nobody on the waitlist is told on a decline: the slot
 * is open, but taking it would be another late request for the same check.
 */
export async function answerLateRequest(
  admin: AdminClient,
  input: { eventId: string; memberId: string; decision: 'confirm' | 'decline'; answeredBy: string },
): Promise<EventActionResult<RegistrationRow>> {
  const { data: reg } = await admin
    .from('event_registrations')
    .select('id, event_id, member_id, guests, status, joined_at, awaiting_confirmation')
    .eq('event_id', input.eventId)
    .eq('member_id', input.memberId)
    .eq('status', 'joined')
    .maybeSingle()
  if (!reg || !reg.awaiting_confirmation) return { ok: false, error: 'not_awaiting' }

  const { error } = input.decision === 'confirm'
    ? await admin.from('event_registrations').update({ awaiting_confirmation: false }).eq('id', reg.id).eq('awaiting_confirmation', true)
    : await admin
        .from('event_registrations')
        .update({ status: 'cancelled', awaiting_confirmation: false, cancelled_at: new Date().toISOString(), cancelled_by: input.answeredBy })
        .eq('id', reg.id)
        .eq('awaiting_confirmation', true)
  if (error) return { ok: false, error: 'failed' }
  return { ok: true, value: reg as RegistrationRow }
}

/** Cancels a sign-up; returns the slots open afterwards (tell the waitlist if > 0). */
export async function cancelEventRegistration(
  admin: AdminClient,
  input: { registrationId: string; cancelledBy: string },
): Promise<EventActionResult<number>> {
  const { data, error } = await admin.rpc('cancel_event_registration', {
    p_registration_id: input.registrationId,
    p_cancelled_by: input.cancelledBy,
  })
  if (error) return { ok: false, error: errorFromSql(error.message) }
  return { ok: true, value: Number(data) || 0 }
}
