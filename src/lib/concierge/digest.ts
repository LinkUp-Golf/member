// What the concierge knows: the community calendar from today on, written out
// as plain lines it can read. Pure, so it's tested; the loader is ./calendar.
//
// The concierge is given the whole calendar rather than tools to query it. A
// few months of events is a couple of pages of text, and one read of all of
// it answers "is there room on the 17th", "when is the next multi-foursome
// group" and "when is Sam playing" alike, with nothing for it to look up
// wrongly. Everything here is what a member already sees on /calendar: dates,
// venues, slots, who's playing. Never an email address or phone number.

import { noticeTime } from '@/lib/events/notices'
import { effectiveTeeTime, openSlots, totalSlots, type EventRow, type RegistrationRow } from '@/lib/events/rules'

export interface DigestEvent extends Pick<
  EventRow,
  'id' | 'event_date' | 'tee_time' | 'actual_tee_time' | 'foursomes' | 'price' | 'host_member_id' | 'confirmed_with_course'
> {
  venue: string
  city: string | null
  /** The last date members may join this event's venue (today + booking window). */
  joinableUntil: string
  /** The venue's community ('San Diego'), and what guests this event takes (guestRule). */
  community?: string | null
  guestRule?: string
}

export type DigestRegistration = Pick<RegistrationRow, 'event_id' | 'member_id' | 'guests' | 'status' | 'awaiting_confirmation'>

/** 'Wednesday, January 20, 2027' from 'YYYY-MM-DD'. The year matters: the calendar crosses one. */
export function fullDate(date: string): string {
  return new Date(`${date.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', year: 'numeric', timeZone: 'UTC',
  })
}

function money(value: number | string | null): string | null {
  if (value === null || value === '') return null
  const n = Number(value)
  return Number.isFinite(n) ? `$${n.toFixed(2).replace(/\.00$/, '')}` : null
}

function guestsNote(guests: number): string {
  return guests > 0 ? ` (+${guests} guest${guests === 1 ? '' : 's'})` : ''
}

/** One event as one line. */
export function eventLine(
  event: DigestEvent,
  registrations: readonly DigestRegistration[],
  names: ReadonlyMap<string, string>,
): string {
  const name = (id: string) => names.get(id) ?? 'a member'
  const joined = registrations.filter(r => r.status === 'joined' && r.member_id !== event.host_member_id)
  const waitlisted = registrations.filter(r => r.status === 'waitlisted').length
  const open = openSlots(event, registrations)
  const total = totalSlots(event)

  const players = [
    ...(event.host_member_id ? [`${name(event.host_member_id)} (host)`] : []),
    ...joined.map(r => `${name(r.member_id)}${guestsNote(r.guests)}${r.awaiting_confirmation ? ' (request awaiting confirmation)' : ''}`),
  ]

  const parts = [
    `${fullDate(event.event_date)}, ${noticeTime(effectiveTeeTime(event))}`,
    event.city ? `${event.venue} (${event.city})` : event.venue,
    event.community ? `${event.community} community` : null,
    `${event.foursomes} foursome${event.foursomes === 1 ? '' : 's'}`,
    event.confirmed_with_course ? 'confirmed with the course' : 'tentative (not yet confirmed with the course)',
    money(event.price) ? `${money(event.price)} per player` : null,
    open > 0 ? `${open} of ${total} slots open` : `full (${total} slots)`,
    waitlisted ? `${waitlisted} on the waitlist` : null,
    event.guestRule ? `guests: ${event.guestRule}` : null,
    event.event_date > event.joinableUntil ? `opens for joining on ${fullDate(event.joinableUntil)}` : null,
    `playing: ${players.length ? players.join(', ') : 'nobody yet'}`,
  ]
  return `- ${parts.filter(Boolean).join(' · ')}`
}

/** The asker's own sign-ups, one line each. */
export function myRoundLines(
  askerId: string,
  events: readonly DigestEvent[],
  registrationsByEvent: ReadonlyMap<string, readonly DigestRegistration[]>,
): string[] {
  const out: string[] = []
  for (const e of events) {
    const when = `${fullDate(e.event_date)}, ${noticeTime(effectiveTeeTime(e))} at ${e.venue}`
    if (e.host_member_id === askerId) {
      out.push(`- ${when}: hosting`)
      continue
    }
    const mine = (registrationsByEvent.get(e.id) ?? []).find(r => r.member_id === askerId && r.status !== 'cancelled')
    if (!mine) continue
    const state =
      mine.status === 'waitlisted'
        ? 'on the waitlist'
        : mine.awaiting_confirmation
          ? 'requested, awaiting confirmation'
          : 'playing'
    out.push(`- ${when}: ${state}${guestsNote(mine.guests)}`)
  }
  return out
}

/**
 * Days with a multi-foursome group: two or more foursomes at one venue on one
 * day, whether posted as one event or as separate tee times (Greg,
 * 2026-11-29 — Aviara's group days are back-to-back single-foursome events).
 * Worked out here rather than left to the concierge, which read "foursomes"
 * per event and said there were none.
 */
export function multiFoursomeDayLines(
  sorted: readonly DigestEvent[],
  registrationsByEvent: ReadonlyMap<string, readonly DigestRegistration[]>,
): string[] {
  const days = new Map<string, DigestEvent[]>()
  for (const e of sorted) {
    const key = `${e.event_date}|${e.venue}`
    days.set(key, [...(days.get(key) ?? []), e])
  }
  const out: string[] = []
  for (const events of days.values()) {
    const foursomes = events.reduce((n, e) => n + e.foursomes, 0)
    if (foursomes < 2) continue
    const first = events[0] as DigestEvent
    const open = events.reduce((n, e) => n + openSlots(e, registrationsByEvent.get(e.id) ?? []), 0)
    const total = events.reduce((n, e) => n + totalSlots(e), 0)
    const times = events.map(e => noticeTime(effectiveTeeTime(e))).join(', ')
    out.push(
      `- ${fullDate(first.event_date)} at ${first.venue}: ${foursomes} foursomes (tee time${events.length === 1 ? '' : 's'} ${times}), ${open} of ${total} slots open`,
    )
  }
  return out
}

export interface Digest {
  today: string
  askerId: string
  askerName: string
  events: readonly DigestEvent[]
  registrations: readonly DigestRegistration[]
  names: ReadonlyMap<string, string>
}

/** The whole calendar, and the asker's place in it, as the concierge reads it. */
export function calendarDigest(d: Digest): string {
  const byEvent = new Map<string, DigestRegistration[]>()
  for (const r of d.registrations) {
    if (r.status === 'cancelled') continue
    byEvent.set(r.event_id, [...(byEvent.get(r.event_id) ?? []), r])
  }
  const sorted = [...d.events].sort((a, b) =>
    a.event_date === b.event_date
      ? effectiveTeeTime(a).localeCompare(effectiveTeeTime(b))
      : a.event_date.localeCompare(b.event_date),
  )
  const mine = myRoundLines(d.askerId, sorted, byEvent)
  const groups = multiFoursomeDayLines(sorted, byEvent)

  return [
    `Today is ${fullDate(d.today)} (Pacific time). All times are the course's local time.`,
    '',
    `THE MEMBER WHO WROTE: ${d.askerName}`,
    '',
    `THEIR ROUNDS FROM TODAY ON:`,
    ...(mine.length ? mine : ['- none']),
    '',
    `MULTI-FOURSOME GROUP DAYS (2 or more foursomes at one venue on one day):`,
    ...(groups.length ? groups : ['- none']),
    '',
    `EVERY EVENT ON THE CALENDAR FROM TODAY ON (${sorted.length}):`,
    ...(sorted.length ? sorted.map(e => eventLine(e, byEvent.get(e.id) ?? [], d.names)) : ['- none posted']),
  ].join('\n')
}
