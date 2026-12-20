// The monthly schedule email (Greg, 2026-12-20): on the 2nd of every month,
// every San Diego member is emailed the confirmed multi-foursome days at
// Aviara for the next 60 days. Pure, so it's tested; the sending is
// /api/cron/monthly-schedule.
//
// A multi-foursome day is two or more foursomes on one day, whether posted as
// one event or as separate tee times (the same rule as the concierge's
// multiFoursomeDayLines: Aviara's group days are back-to-back single-foursome
// events). Only foursomes confirmed with the course count, so a day with one
// confirmed and one tentative foursome isn't listed yet.

import { escapeHtml } from '@/lib/email/template'
import { personName } from './contact-list'
import { noticeTime } from './notices'
import { effectiveTeeTime, openSlots, type EventRow, type RegistrationRow } from './rules'

/** The day of the month it goes out, on the venue's calendar. */
export const SCHEDULE_SEND_DAY = 2
/** How far ahead it lists, counted from the day it's sent. */
export const SCHEDULE_DAYS = 60
/** Introductions come first: everyone is asked to be there this long before the first tee time. */
export const INTRODUCTION_MINUTES = 15

export const SCHEDULE_SUBJECT = 'Confirmed multi-foursome events at Aviara for the next 2 months'

/** Greg's wording. The greeting above it is the email's heading, and the table goes below. */
export const SCHEDULE_MESSAGE = [
  'The confirmed multi-foursome events at Aviara for the next 2 months are listed below.',
  'Come alone, bring a guest, or invite a member on the app to join you, but sign up now because these events do sell out.',
  'Greg',
].join('\n\n')

/** "Hi Sam,", or "Hi there," for a member we hold no first name for. */
export function scheduleGreeting(firstName: string | null | undefined): string {
  return `Hi ${personName(firstName) || 'there'},`
}

export type ScheduleEvent = Pick<
  EventRow,
  'id' | 'event_date' | 'tee_time' | 'actual_tee_time' | 'foursomes' | 'host_member_id' | 'confirmed_with_course' | 'status'
>
export type ScheduleRegistration = Pick<RegistrationRow, 'event_id' | 'member_id' | 'guests' | 'status'>

export interface ScheduleDay {
  date: string
  foursomes: number
  /** HH:MM, INTRODUCTION_MINUTES before the day's first tee time. */
  startTime: string
  seats: number
}

function minutesBefore(time: string, minutes: number): string {
  const [h = '0', m = '0'] = time.split(':')
  const total = Math.max(0, Number(h) * 60 + Number(m) - minutes)
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`
}

/** One venue's confirmed multi-foursome days, in date order. A full day is listed, with no seats. */
export function scheduleDays(
  events: readonly ScheduleEvent[],
  registrations: readonly ScheduleRegistration[],
): ScheduleDay[] {
  const byDate = new Map<string, ScheduleEvent[]>()
  for (const e of events) {
    if (e.status !== 'scheduled' || !e.confirmed_with_course) continue
    byDate.set(e.event_date, [...(byDate.get(e.event_date) ?? []), e])
  }
  return [...byDate]
    .map(([date, list]) => ({
      date,
      foursomes: list.reduce((n, e) => n + e.foursomes, 0),
      startTime: minutesBefore(list.map(effectiveTeeTime).sort()[0] as string, INTRODUCTION_MINUTES),
      seats: list.reduce((n, e) => n + openSlots(e, registrations.filter(r => r.event_id === e.id)), 0),
    }))
    .filter(d => d.foursomes >= 2)
    .sort((a, b) => a.date.localeCompare(b.date))
}

const HEADERS = ['Date', 'Foursomes', 'Start time', 'Seats available'] as const

/** 'Fri, Jan 15' */
function shortDate(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC',
  })
}

const cells = (d: ScheduleDay): string[] => [
  shortDate(d.date), String(d.foursomes), noticeTime(d.startTime), d.seats > 0 ? String(d.seats) : 'Full',
]

/** The table, as a row of the email's card. */
export function scheduleTableHtml(days: readonly ScheduleDay[]): string {
  const FONT = "'Lexend Deca',-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif"
  const base = `font-family:${FONT};font-size:13px;line-height:19px;padding:9px 6px;border-bottom:1px solid #DDE5F5;`
  const align = (i: number) => (i === 1 || i === 3 ? 'center' : 'left')
  const head = HEADERS.map((h, i) =>
    `<th align="${align(i)}" valign="bottom" style="${base}font-weight:600;color:#001040;">${h}</th>`).join('')
  const rows = days.map(d => `<tr>${cells(d).map((c, i) =>
    `<td align="${align(i)}" style="${base}color:#555355;white-space:nowrap;">${escapeHtml(c)}</td>`).join('')}</tr>`).join('\n')
  return `<tr><td style="padding:0 0 14px 0;">
<table width="100%" cellpadding="0" cellspacing="0" border="0" style="width:100%;border-collapse:collapse;">
<tr>${head}</tr>
${rows}
</table>
</td></tr>`
}

/** The same table for the plain-text part. */
export function scheduleTableText(days: readonly ScheduleDay[]): string {
  return [HEADERS.join(' | '), ...days.map(d => cells(d).join(' | '))].join('\n')
}
