import { describe, expect, it } from 'vitest'
import {
  SCHEDULE_MESSAGE,
  scheduleDays,
  scheduleGreeting,
  scheduleTableHtml,
  scheduleTableText,
  type ScheduleEvent,
} from '@/lib/events/monthly-schedule'

const event = (id: string, date: string, time: string, over: Partial<ScheduleEvent> = {}): ScheduleEvent => ({
  id, event_date: date, tee_time: time, actual_tee_time: null, foursomes: 1,
  host_member_id: null, confirmed_with_course: true, status: 'scheduled', ...over,
})
const joined = (event_id: string, member_id: string, guests = 0) => ({ event_id, member_id, guests, status: 'joined' as const })

describe('scheduleDays', () => {
  it('adds up separate tee times on one day, starting 15 minutes before the first', () => {
    const days = scheduleDays(
      [
        event('b', '2027-01-15', '12:08:00'),
        event('a', '2027-01-15', '12:00:00', { host_member_id: 'greg' }),
      ],
      [joined('a', 'sam', 1), joined('b', 'dana')],
    )
    expect(days).toEqual([{ date: '2027-01-15', foursomes: 2, startTime: '11:45', seats: 4 }])
  })

  it('lists one event with several foursomes, by the club’s actual tee time', () => {
    const days = scheduleDays([event('a', '2027-03-20', '13:30:00', { actual_tee_time: '13:10:00', foursomes: 3 })], [])
    expect(days).toEqual([{ date: '2027-03-20', foursomes: 3, startTime: '12:55', seats: 12 }])
  })

  it('leaves out single foursomes, tentative ones and cancelled ones', () => {
    expect(scheduleDays([
      event('a', '2027-01-10', '12:08:00'),
      event('b', '2027-01-11', '12:08:00'),
      event('c', '2027-01-11', '12:17:00', { confirmed_with_course: false }),
      event('d', '2027-01-12', '12:08:00'),
      event('e', '2027-01-12', '12:17:00', { status: 'cancelled' }),
    ], [])).toEqual([])
  })

  it('keeps date order across the new year', () => {
    const days = scheduleDays([
      event('a', '2027-01-02', '12:00', { foursomes: 2 }),
      event('b', '2026-12-31', '12:00', { foursomes: 2 }),
    ], [])
    expect(days.map(d => d.date)).toEqual(['2026-12-31', '2027-01-02'])
  })
})

describe('the email', () => {
  it('greets by first name, and reads sensibly without one', () => {
    expect(scheduleGreeting('SAM')).toBe('Hi Sam,')
    expect(scheduleGreeting(null)).toBe('Hi there,')
  })

  it('is signed by Greg', () => {
    expect(SCHEDULE_MESSAGE.endsWith('Greg')).toBe(true)
  })

  it('has the four columns, and says Full when no seats are left', () => {
    const days = [
      { date: '2027-01-15', foursomes: 4, startTime: '11:45', seats: 9 },
      { date: '2027-01-22', foursomes: 2, startTime: '11:53', seats: 0 },
    ]
    expect(scheduleTableText(days)).toBe(
      'Date | Foursomes | Start time | Seats available\nFri, Jan 15 | 4 | 11:45 AM | 9\nFri, Jan 22 | 2 | 11:53 AM | Full',
    )
    const html = scheduleTableHtml(days)
    for (const text of ['Seats available', 'Fri, Jan 15', '11:45 AM', 'Full']) expect(html).toContain(text)
  })
})
