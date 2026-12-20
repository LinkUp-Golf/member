// Who may bring a guest to a calendar event (Greg, 2026-12-20). Pure, so it's
// tested.
//
//   San Diego, Aviara (the tee-sheet-synced venue)  guests welcome at every event
//   San Diego, hosted venues, one foursome          no guests
//   San Diego, hosted venues, 2+ foursomes          if the venue's switch is on
//   Other communities, one foursome                 1 guest for the whole event
//   Other communities, 2+ foursomes                 guests welcome
//
// And everywhere, one non-member guest per member per calendar month (the
// month of the round): members should bring people in as future members, not
// fill rounds with their own colleagues. Visiting family, or friends at a
// foursome that's only the member and the host, are the exceptions, and a
// person decides those, so they go through the request below.
//
// Where guests are welcome, a member may ask for more than that. The extra
// guest's slot is held, tentatively, until the event's host or an admin
// approves it (event_registrations.guests_requested, 20261220000001).

import { FOURSOME, type EventRow, type RegistrationRow } from './rules'

const SAN_DIEGO = 'san-diego'
/** Non-member guests a member may bring in a calendar month without asking. */
export const GUESTS_PER_MONTH = 1
/** The most guests one sign-up may name, requests included: a foursome less the member. */
export const MAX_GUESTS_NAMED = FOURSOME - 1

export interface GuestPolicy {
  /** Guests a member may bring to this event without asking. 0 = it takes none at all. */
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
  /** courses.allow_non_member_guests. The number beside it is for the old booking screens. */
  allowsGuests: boolean
}

export function guestPolicy(event: Pick<EventRow, 'foursomes'>, venue: GuestVenue): GuestPolicy {
  const several = event.foursomes >= 2
  if (venue.community && venue.community !== SAN_DIEGO) return { perMember: GUESTS_PER_MONTH, perEvent: several ? null : 1 }
  return venue.synced || (several && venue.allowsGuests) ? { perMember: GUESTS_PER_MONTH, perEvent: null } : NO_GUESTS
}

type GuestReg = Pick<RegistrationRow, 'member_id' | 'guests' | 'status' | 'guests_requested'>

/** The calendar month a round counts in: 'YYYY-MM'. */
export const guestMonth = (eventDate: string): string => eventDate.slice(0, 7)

/**
 * How many guests this member may still bring without asking. `usedThisMonth`
 * is their approved guests at other events in the same month.
 */
export function guestsWithoutAsking(policy: GuestPolicy, registrations: readonly GuestReg[], memberId: string, usedThisMonth: number): number {
  const mine = Math.max(0, Math.min(policy.perMember, GUESTS_PER_MONTH - usedThisMonth))
  if (policy.perEvent === null) return mine
  const others = registrations
    .filter(r => r.status === 'joined' && r.member_id !== memberId)
    .reduce((n, r) => n + Math.max(0, r.guests - (r.guests_requested ?? 0)), 0)
  return Math.max(0, Math.min(mine, policy.perEvent - others))
}

/** The most guests a sign-up may name here, requests included. */
export function mostGuests(policy: GuestPolicy): number {
  return policy.perMember > 0 ? Math.max(policy.perMember, MAX_GUESTS_NAMED) : 0
}

/** How many of a member's guests have to be approved. */
export function guestsToApprove(policy: GuestPolicy, registrations: readonly GuestReg[], memberId: string, guests: number, usedThisMonth: number): number {
  return Math.max(0, guests - guestsWithoutAsking(policy, registrations, memberId, usedThisMonth))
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
  const month = 'one non-member guest per member per calendar month'
  return policy.perEvent !== null ? `one for the whole event, and ${month}; more by request` : `welcome, ${month}; more by request`
}
