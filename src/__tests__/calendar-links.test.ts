import { describe, it, expect } from 'vitest'
import {
  calendarLinks,
  calendarToken,
  googleCalendarUrl,
  icsFile,
  outlookCalendarUrl,
  roundCalendarEntry,
  verifyCalendarToken,
  CALENDAR_FILE_PATH,
} from '@/lib/email/calendar'
import { renderNotificationEmail } from '@/lib/email/template'

// The "Add to your calendar" links on the round emails. The time is the part
// that would be silently wrong: a tee time at the venue's clock has to land in
// the member's calendar at the same moment, whatever timezone they're in.

const round = roundCalendarEntry({
  uid: 'booking-abc',
  venue: 'Aviara',
  date: '2027-01-20',
  teeTime: '13:30:00',
  timezone: 'America/Los_Angeles',
  address: '7100 Aviara Resort Dr, Carlsbad',
  durationMins: 300,
})

describe('roundCalendarEntry', () => {
  it('turns the venue-local tee time into UTC', () => {
    expect(round.start).toBe('2027-01-20T21:30:00.000Z') // PST is UTC-8
    expect(round.end).toBe('2027-01-21T02:30:00.000Z')
  })

  it('follows daylight saving', () => {
    const summer = roundCalendarEntry({ uid: 'x', venue: 'Aviara', date: '2027-07-20', teeTime: '13:30', timezone: 'America/Los_Angeles' })
    expect(summer.start).toBe('2027-07-20T20:30:00.000Z') // PDT is UTC-7
  })

  it('reads a tee time without seconds or a leading zero', () => {
    const e = roundCalendarEntry({ uid: 'x', venue: 'V', date: '2027-01-20', teeTime: '9:05', timezone: 'UTC' })
    expect(e.start).toBe('2027-01-20T09:05:00.000Z')
  })

  it('uses the fallback round length when the venue has none', () => {
    const e = roundCalendarEntry({ uid: 'x', venue: 'V', date: '2027-01-20', teeTime: '08:00', timezone: 'UTC', durationMins: null })
    expect(new Date(e.end).getTime() - new Date(e.start).getTime()).toBe(300 * 60 * 1000)
  })

  it('names the venue and its address', () => {
    expect(round.title).toBe('Golf at Aviara')
    expect(round.location).toBe('Aviara, 7100 Aviara Resort Dr, Carlsbad')
  })
})

describe('calendar links', () => {
  it('Google gets compact UTC dates', () => {
    const url = new URL(googleCalendarUrl(round))
    expect(url.host).toBe('calendar.google.com')
    expect(url.searchParams.get('dates')).toBe('20270120T213000Z/20270121T023000Z')
    expect(url.searchParams.get('text')).toBe('Golf at Aviara')
  })

  it('Outlook gets ISO dates and %20 for spaces, not +', () => {
    const raw = outlookCalendarUrl(round)
    expect(raw).toContain('subject=Golf%20at%20Aviara')
    expect(raw).not.toContain('+')
    const url = new URL(raw)
    expect(url.host).toBe('outlook.live.com')
    expect(url.searchParams.get('startdt')).toBe('2027-01-20T21:30:00Z')
    expect(new URL(outlookCalendarUrl(round, 'outlook.office.com')).host).toBe('outlook.office.com')
  })

  it('offers Google, Outlook, Office 365 and Apple, in that order', () => {
    const links = calendarLinks(round, 'https://app.linkup.golf', 'key')
    expect(links.map(l => l.label)).toEqual(['Google', 'Outlook', 'Office 365', 'Apple'])
    expect(links[3]?.url.startsWith(`https://app.linkup.golf${CALENDAR_FILE_PATH}?t=`)).toBe(true)
  })

  it('leaves Apple out when there is no key to sign with', () => {
    expect(calendarLinks(round, 'https://app.linkup.golf', '').map(l => l.label)).toEqual(['Google', 'Outlook', 'Office 365'])
  })
})

describe('the signed .ics token', () => {
  it('round-trips the event', () => {
    const back = verifyCalendarToken(calendarToken(round, 'key'), 'key')
    expect(back).toEqual(round)
  })

  it('refuses an edited token or the wrong key', () => {
    const token = calendarToken(round, 'key')
    expect(verifyCalendarToken(token, 'other')).toBeNull()
    const [body, sig] = token.split('.')
    const forged = Buffer.from(JSON.stringify({ u: 'x', t: 'Free money', s: round.start, e: round.end })).toString('base64url')
    expect(verifyCalendarToken(`${forged}.${sig}`, 'key')).toBeNull()
    expect(verifyCalendarToken(body, 'key')).toBeNull()
    expect(verifyCalendarToken('', 'key')).toBeNull()
  })
})

describe('icsFile', () => {
  const ics = icsFile(round, new Date('2026-12-12T10:00:00Z'))

  it('is a VEVENT with UTC times and CRLF lines', () => {
    expect(ics).toContain('BEGIN:VEVENT\r\n')
    expect(ics).toContain('DTSTART:20270120T213000Z\r\n')
    expect(ics).toContain('DTEND:20270121T023000Z\r\n')
    expect(ics).toContain('UID:booking-abc@linkup.golf\r\n')
    expect(ics.endsWith('END:VCALENDAR\r\n')).toBe(true)
  })

  it('escapes commas and folds long lines', () => {
    expect(ics).toContain('LOCATION:Aviara\\, 7100 Aviara Resort Dr\\, Carlsbad')
    for (const line of ics.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75)
  })
})

describe('the email', () => {
  const base = {
    heading: "You're booked in",
    body: 'Aviara on Wednesday at 1:30pm.',
    ctaUrl: 'https://app.linkup.golf/book',
    ctaLabel: 'View my booking',
    logoUrl: 'https://app.linkup.golf/logos/logo-full-color.png',
    settingsUrl: 'https://app.linkup.golf/more/settings',
    unsubscribeUrl: '',
  }

  it('shows the links under the button, in both parts', () => {
    const links = calendarLinks(round, 'https://app.linkup.golf', 'key')
    const { html, text } = renderNotificationEmail({ ...base, calendarLinks: links })
    expect(html).toContain('Add to your calendar:')
    expect(html).toContain('>Office 365</a>')
    expect(html.indexOf('View my booking')).toBeLessThan(html.indexOf('Add to your calendar'))
    expect(text).toContain('Google: https://calendar.google.com/')
  })

  it('shows nothing when the email has no round', () => {
    const { html, text } = renderNotificationEmail(base)
    expect(html).not.toContain('Add to your calendar')
    expect(text).not.toContain('Add to your calendar')
  })
})
