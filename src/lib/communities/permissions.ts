// Who may do what with venues and events. Pure, so it's tested; the one place
// these rules live, for the admin screens, the API routes and the community
// calendar's events.
//
// The host model (Greg, 2026-12-05) has no community Captain:
//   * Admins (`members.is_admin`) act everywhere: any community, any venue,
//     any event, and they approve hosts and venues.
//   * A Host posts events only at venues they've been approved for
//     (`host_venues.status = 'approved'`). A venue may have several hosts, and
//     each event names its own.
//   * (2026-11-30) A Host changes, confirms or cancels only the events they host
//     themselves, names only themselves as host, and sees the players without
//     changing them: adding, removing and late bookings are for admins.
//
// Until 2026-12-06 a Captain also acted within their own community. That
// version is the git tag `captain-model`; the communities.captain_* columns are
// kept so it can be restored (docs/decisions.md).
//
// Schema: communities, courses.community_id, host_venues.status
// (20261128000003).

export interface Actor {
  memberId: string
  isAdmin: boolean
  /** Venues this member is an approved host at. */
  hostVenueIds: readonly string[]
}

/** As much of a venue as the rules need. */
export interface VenueRef {
  id: string
  community_id: string | null
}

export const NO_ACCESS: Omit<Actor, 'memberId'> = { isAdmin: false, hostVenueIds: [] }

/** Runs the community: its settings, its venues, its hosts. Admins only. */
export function canManageCommunity(actor: Actor): boolean {
  return actor.isAdmin
}

/** Approves (or declines) a venue proposed for the community. */
export function canApproveVenue(actor: Actor): boolean {
  return canManageCommunity(actor)
}

/** Approves (or revokes) a host at a venue. */
export function canApproveHostAt(actor: Actor): boolean {
  return canManageCommunity(actor)
}

/** Posts events at this venue, and sees the ones there. */
export function canManageEventsAt(actor: Actor, venue: VenueRef): boolean {
  return canManageCommunity(actor) || actor.hostVenueIds.includes(venue.id)
}

/** Changes, confirms or cancels this event. */
export function canEditEvent(actor: Actor, venue: VenueRef, event: { host_member_id: string | null }): boolean {
  if (canManageCommunity(actor)) return true
  return actor.hostVenueIds.includes(venue.id) && event.host_member_id === actor.memberId
}

/** Adds or removes players on this venue's events, and answers late requests. */
export function canManagePlayers(actor: Actor): boolean {
  return canManageCommunity(actor)
}

/**
 * Why this person can't be named as an event's host, or null when they can.
 * Admins name nobody (a public course), one of `allowed` (the venue's approved
 * hosts and its lead host) or whoever already hosts it there. A Host names
 * themselves.
 */
export function namedHostProblem(
  actor: Actor,
  hostId: string | null,
  allowed: readonly string[],
  current: string | null = null,
): string | null {
  if (!canManageCommunity(actor)) {
    return hostId === actor.memberId ? null : 'You can only post events you host yourself.'
  }
  if (!hostId || hostId === current || allowed.includes(hostId)) return null
  return 'That person isn’t an approved host at this venue.'
}

/** Whether a date is closed to this member: a Host can't post or change a past event. */
export function isPastForHost(actor: Actor, date: string, today: string): boolean {
  return !canManageCommunity(actor) && date < today
}

/** Whether this member sees the admin module. */
export function canOpenAdmin(actor: Actor): boolean {
  return actor.isAdmin
}

/** The venues a member may list events at, out of a set of venues. */
export function venuesForEvents<T extends VenueRef>(actor: Actor, venues: readonly T[]): T[] {
  return venues.filter(v => canManageEventsAt(actor, v))
}
