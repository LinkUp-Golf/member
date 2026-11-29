import { describe, it, expect } from 'vitest'
import { changeLines, noticeDate, noticeTime } from '@/lib/events/notices'
import { NotificationTemplates } from '@/lib/push'

describe('changeLines', () => {
  it('calls out date, time and price changes', () => {
    expect(changeLines([
      { field: 'date', from: '2027-01-20', to: '2027-01-21' },
      { field: 'tee_time', from: '12:08', to: '12:40' },
      { field: 'price', from: 150, to: 175 },
    ])).toEqual([
      'The date is now Thursday, January 21 (was Wednesday, January 20).',
      'The tee time is now 12:40 PM (was 12:08 PM).',
      'The price is now $175 (was $150).',
    ])
  })

  it('names the new venue and host through the lookups, and skips foursomes', () => {
    expect(changeLines(
      [
        { field: 'venue', from: 'a', to: 'b' },
        { field: 'host', from: 'greg', to: 'jim' },
        { field: 'foursomes', from: 1, to: 2 },
      ],
      { venue: () => 'Torrey Pines', host: () => 'Jim O’Grady' },
    )).toEqual(["It's now at Torrey Pines.", 'The host is now Jim O’Grady.'])
  })

  it('formats dates and times plainly', () => {
    expect(noticeDate('2027-03-14')).toBe('Sunday, March 14')
    expect(noticeTime('13:30:00')).toBe('1:30 PM')
  })
})

describe('event notices', () => {
  const venue = 'Park Hyatt Aviara Golf Club'
  it('says a grey event is tentative and free to cancel', () => {
    const n = NotificationTemplates.eventJoined(venue, 'Wednesday, January 20', '12:08 PM', false)
    expect(n.body).toContain('tentative')
    expect(n.body).toContain('cancel free')
    expect(n.url).toBe('/calendar')
  })

  it('calls out changes in the confirmation, with the free-cancel line', () => {
    const n = NotificationTemplates.eventConfirmed(venue, 'Wednesday, January 20', '12:40 PM', ['The tee time is now 12:40 PM (was 12:08 PM).'])
    expect(n.body).toContain('The tee time is now 12:40 PM')
    expect(n.body).toContain('cancel free')
    const plain = NotificationTemplates.eventConfirmed(venue, 'Wednesday, January 20', '12:08 PM', [])
    expect(plain.body).not.toContain('cancel free')
  })

  it('tells the whole waitlist a slot opened, first come first served', () => {
    const n = NotificationTemplates.eventSlotOpen(venue, 'Wednesday, January 20', '12:08 PM', 1)
    expect(n.body).toContain('first')
  })
})
