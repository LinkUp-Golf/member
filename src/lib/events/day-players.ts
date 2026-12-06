// Who is signed up on each day of the community calendar, as one list per
// venue-day however many foursomes it has. Pure, so it's tested.
//
// A day can be one event with several foursomes or several events at separate
// tee times; members see the same thing for both: everyone, once each, not
// split by tee time (client, 2026-12-01; at Aviara the pairings are only made
// the evening before). Read by the faces on the month grid and the
// "Who's playing" list under it.

export interface EventPlayer {
  id: string
  name: string
  avatar_url?: string | null
  host: boolean
  guests: number
  /** A late request, held until an admin confirms it with the club. */
  tentative?: boolean
}

/** One person on a day, with every event they're in there added together. */
export interface DayPlayer {
  id: string
  name: string
  avatarUrl: string | null
  host: boolean
  guests: number
  /** Every place they hold that day is a late request. */
  tentative: boolean
  isSelf: boolean
}

export interface VenueDay {
  venueId: string
  venueName: string
  players: DayPlayer[]
  slotsTaken: number
  slotsTotal: number
  foursomes: number
}

interface DayEvent {
  venue: { id: string; name: string }
  foursomes: number
  slots_taken: number
  slots_total: number
  players: readonly EventPlayer[]
}

function merge(events: readonly DayEvent[], selfId: string | null): DayPlayer[] {
  const people = new Map<string, DayPlayer>()
  for (const p of events.flatMap(e => e.players)) {
    const seen = people.get(p.id)
    if (!seen) {
      people.set(p.id, {
        id: p.id,
        name: p.name,
        avatarUrl: p.avatar_url ?? null,
        host: p.host,
        guests: p.guests,
        tentative: !!p.tentative,
        isSelf: p.id === selfId,
      })
    } else {
      seen.host = seen.host || p.host
      seen.guests += p.guests
      seen.tentative = seen.tentative && !!p.tentative
    }
  }
  return Array.from(people.values())
}

const byName = (a: DayPlayer, b: DayPlayer) => a.name.localeCompare(b.name)

/**
 * A day's events as one list per venue: hosts first, in the order of their
 * events (the first foursome's host leads: they're the first player of the day,
 * Greg 2026-12-05), then the reader, then by name. `events` come in tee-time
 * order.
 */
export function venueDays(events: readonly DayEvent[], selfId: string | null): VenueDay[] {
  const byVenue = new Map<string, DayEvent[]>()
  for (const e of events) byVenue.set(e.venue.id, [...(byVenue.get(e.venue.id) ?? []), e])
  return Array.from(byVenue.values())
    .map(list => ({
      venueId: list[0]!.venue.id,
      venueName: list[0]!.venue.name,
      players: (() => {
        const people = merge(list, selfId)
        const order = new Map(people.map((p, i) => [p.id, i]))
        return people.sort(
          (a, b) => Number(b.host) - Number(a.host)
            || (a.host && b.host ? order.get(a.id)! - order.get(b.id)! : 0)
            || Number(b.isSelf) - Number(a.isSelf) || byName(a, b),
        )
      })(),
      slotsTaken: list.reduce((n, e) => n + e.slots_taken, 0),
      slotsTotal: list.reduce((n, e) => n + e.slots_total, 0),
      foursomes: list.reduce((n, e) => n + Math.max(1, e.foursomes), 0),
    }))
    .sort((a, b) => a.venueName.localeCompare(b.venueName))
}

/**
 * The people on a date of the month grid, across its venues: the reader first,
 * so their own rounds stand out, and hosts last — a venue's lead host is on
 * nearly every day, and their face leading each date would say nothing.
 */
export function dayFaces(events: readonly DayEvent[], selfId: string | null): DayPlayer[] {
  return merge(events, selfId).sort(
    (a, b) => Number(b.isSelf) - Number(a.isSelf) || Number(a.host) - Number(b.host) || byName(a, b),
  )
}

/** Up to `max` circles: everyone if they fit, otherwise the last one is "+n". */
export function faceStack<T>(people: readonly T[], max: number): { shown: T[]; more: number } {
  if (people.length <= max) return { shown: [...people], more: 0 }
  return { shown: people.slice(0, max - 1), more: people.length - (max - 1) }
}
