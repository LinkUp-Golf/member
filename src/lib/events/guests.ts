// Who may bring a guest to a calendar event (Greg, 2026-12-20). Pure, so it's
// tested.
//
//   San Diego, Aviara (the tee-sheet-synced venue)  guests welcome at every event,
//                                                  up to the venue's number per member
//   San Diego, hosted venues, one foursome          no guests
//   San Diego, hosted venues, 2+ foursomes          the venue's own setting, as before
//   Other communities, one foursome                 1 guest for the whole event
//   Other communities, 2+ foursomes                 1 guest per member
//
// Where guests are welcome, a member may ask for more than that. The extra
// guest's slot is held, tentatively, until the event's host or an admin
// approves it (event_registrations.guests_requested, 20261220000001).

import { FOURSOME, type EventRow, type RegistrationRow } from './rules'

const SAN_DIEGO = 'san-diego'
/** The most guests one sign-up may name, requests included: a foursome less the member. */
export const MAX_GUESTS_NAMED = FOURSOME - 1

export interface GuestPolicy {
  /** Guests a member may bring without asking. 0 = this event takes none at all. */
  perMember: number
  /** The most for the whole event without asking; null = no such limit. */
  perEvent: number | null
}

export const NO_GUESTS: GuestPolicy = { perMember: 0, perEvent: null }

export interface GuestVenue {
  /** communities.slug; null where the venue has no community. */
  community: string | null
  /** courses.tee_sheet_synced: Aviara. */
  synced: boolean
  /** courses.allow_non_member_guests and max_non_member_guests. */
  allowsGuests: boolean
  maxGuests: number
}

export function guestPolicy(event: Pick<EventRow, 'foursomes'>, venue: GuestVenue): GuestPolicy {
  const several = event.foursomes >= 2
  if (venue.community && venue.community !== SAN_DIEGO) return { perMember: 1, perEvent: several ? null : 1 }
  if (venue.synced) return { perMember: Math.max(1, venue.maxGuests), perEvent: null }
  return several && venue.allowsGuests ? { perMember: venue.maxGuests, perEvent: null } : NO_GUESTS
}

type GuestReg = Pick<RegistrationRow, 'member_id' | 'guests' | 'status' | 'guests_requested'>

/** How many guests this member may still bring without asking. */
export function guestsWithoutAsking(policy: GuestPolicy, registrations: readonly GuestReg[], memberId: string): number {
  if (policy.perEvent === null) return policy.perMember
  const others = registrations
    .filter(r => r.status === 'joined' && r.member_id !== memberId)
    .reduce((n, r) => n + Math.max(0, r.guests - (r.guests_requested ?? 0)), 0)
  return Math.max(0, Math.min(policy.perMember, policy.perEvent - others))
}

/** The most guests a sign-up may name here, requests included. */
export function mostGuests(policy: GuestPolicy): number {
  return policy.perMember > 0 ? Math.max(policy.perMember, MAX_GUESTS_NAMED) : 0
}

/** How many of a member's guests have to be approved. */
export function guestsToApprove(policy: GuestPolicy, registrations: readonly GuestReg[], memberId: string, guests: number): number {
  return Math.max(0, guests - guestsWithoutAsking(policy, registrations, memberId))
}

interface NamedGuests { guest_names?: string[] | null; guests_requested?: number | null }

/** A sign-up's guests who are in; the ones awaiting approval are the last named. */
export function approvedGuests(r: NamedGuests): string[] {
  const names = r.guest_names ?? []
  return names.slice(0, Math.max(0, names.length - (r.guests_requested ?? 0)))
}

/** A sign-up's guests awaiting approval. */
export function requestedGuests(r: NamedGuests): string[] {
  return (r.guest_names ?? []).slice(approvedGuests(r).length)
}

/** The rule in a few words, for the email concierge's calendar. */
export function guestRule(policy: GuestPolicy): string {
  if (policy.perMember === 0) return 'none'
  if (policy.perEvent !== null) return `${policy.perEvent} for the whole event`
  return `welcome, ${policy.perMember} per member`
}
