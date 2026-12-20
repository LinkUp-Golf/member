// Telling every member a new event is on the calendar (Greg, 2026-12-20).
// Pure, so it's tested; sent by noticePosted in ./notify.
//
//   * Any venue except the tee-sheet-synced one (Aviara), whose rounds are
//     posted daily and go out in the monthly schedule email instead.
//   * Push only, never email: it's a reason to put the app on the home screen
//     and turn notifications on. It's also kept in the app's Notifications
//     list, so a member without push still finds it there.
//   * One notification per posting: a repeating series is one, not one a date.
//   * Not the event's host, nor anyone that host keeps out of their events.

import { addDays } from '@/lib/partners/trial'
import { noticeDate, noticeTime } from './notices'
import { effectiveTeeTime, type EventRow } from './rules'

export type PostedEvent = Pick<EventRow, 'id' | 'course_id' | 'event_date' | 'tee_time' | 'actual_tee_time' | 'host_member_id'>

/** Whether events posted at this venue are announced. */
export function announcesEvents(venue: { tee_sheet_synced?: boolean | null }): boolean {
  return venue.tee_sheet_synced !== true
}

/** What the announcement says, or null when nothing posted is still ahead. */
export function postedWords(
  events: readonly PostedEvent[],
  o: { venue: string; hostName: string | null; today: string; bookingWindowDays: number },
): { title: string; body: string } | null {
  const ahead = events.filter(e => e.event_date >= o.today).sort((a, b) => a.event_date.localeCompare(b.event_date))
  const first = ahead[0]
  const last = ahead[ahead.length - 1]
  if (!first || !last) return null

  const host = o.hostName ? ` with ${o.hostName}` : ''
  // Nobody can join before the venue's booking window reaches the date.
  const opens = addDays(first.event_date, -o.bookingWindowDays)
  const action = opens > o.today ? `Sign-ups open ${noticeDate(opens)}.` : 'Tap to grab a spot.'
  if (ahead.length === 1) {
    return {
      title: `New round at ${o.venue}`,
      body: `${noticeDate(first.event_date)} at ${noticeTime(effectiveTeeTime(first))}${host}. ${action}`,
    }
  }
  return {
    title: `${ahead.length} new rounds at ${o.venue}`,
    body: `${noticeDate(first.event_date)} to ${noticeDate(last.event_date)}${host}. ${action}`,
  }
}
