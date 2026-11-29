// The words of the community calendar's notices: what changed, in sentences
// a member reads. Pure, so it's tested. The notices themselves are
// NotificationTemplates.event* in src/lib/push.ts (push + email via notify*).
//
// Greg (2026-11-28): any change to date, time or price must be called out in
// the confirmation notice, and a member must be able to cancel if the new
// time doesn't work for them — free, since it's their reason.

import { formatTeeTime } from '@/lib/utils'
import type { EventChange } from './rules'

/** "Wednesday, January 20" from 'YYYY-MM-DD'. */
export function noticeDate(date: string): string {
  return new Date(`${date.slice(0, 10)}T12:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC',
  })
}

/** "12:08 PM" */
export function noticeTime(time: string): string {
  return formatTeeTime(time).toUpperCase()
}

function money(value: string | number | null): string {
  if (value === null || value === '') return 'not set'
  const n = Number(value)
  return `$${n.toFixed(2).replace(/\.00$/, '')}`
}

/**
 * One sentence per change members should hear about. Venue and host ids are
 * turned into names by the caller's lookups; foursomes aren't mentioned.
 */
export function changeLines(
  changes: readonly EventChange[],
  names: { venue?: (id: string) => string; host?: (id: string | null) => string } = {},
): string[] {
  const out: string[] = []
  for (const c of changes) {
    switch (c.field) {
      case 'date':
        out.push(`The date is now ${noticeDate(String(c.to))} (was ${noticeDate(String(c.from))}).`)
        break
      case 'tee_time':
        out.push(`The tee time is now ${noticeTime(String(c.to))} (was ${noticeTime(String(c.from))}).`)
        break
      case 'price':
        out.push(`The price is now ${money(c.to)} (was ${money(c.from)}).`)
        break
      case 'venue':
        if (names.venue) out.push(`It's now at ${names.venue(String(c.to))}.`)
        else out.push('The venue has changed.')
        break
      case 'host':
        out.push(c.to ? `The host is now ${names.host?.(String(c.to)) ?? 'someone else'}.` : 'The event no longer has a host.')
        break
      default:
        break
    }
  }
  return out
}

/** The line every change or confirmation notice ends with, when there were changes. */
export const FREE_CANCEL_LINE = "If this doesn't work for you, you can cancel free in the calendar."
