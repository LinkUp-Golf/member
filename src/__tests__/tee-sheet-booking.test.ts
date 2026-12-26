import { describe, it, expect } from 'vitest'
import {
  daysToBook,
  eventStep,
  isDaylightTime,
  MAX_DAYS_PER_RUN,
  openDays,
  parseGroupDays,
  pickGroupTimes,
  SUMMER_GROUP,
  WINTER_GROUP,
  parsePortalTime,
  pickTeeTime,
  reservationsToCatchUp,
  SUMMER_RULE,
  type BookingRule,
  WINTER_RULE,
  type DayEvent,
} from '@/lib/tee-sheet/booking'

// Greg's daily Aviara foursome, booked ahead by the Chrome extension. The
// dates and the time chosen are the parts that would cost him a round, or book
// one he didn't want, if they went wrong.

const TZ = 'America/Los_Angeles'
const res = (...dates: string[]) => dates.map(date => ({ date }))

describe('daysToBook', () => {
  it('books every date after the latest reservation up to the last open date', () => {
    const { days } = daysToBook({ reservations: res('2027-02-10', '2027-02-12'), lastOpen: '2027-02-15', today: '2026-12-17', timezone: TZ })
    expect(days.map(d => d.date)).toEqual(['2027-02-13', '2027-02-14', '2027-02-15'])
    expect(days[0]?.rule).toEqual(WINTER_RULE)
  })

  it('leaves a gap before the latest reservation alone', () => {
    const { days } = daysToBook({ reservations: res('2027-02-10', '2027-02-13'), lastOpen: '2027-02-15', today: '2026-12-17', timezone: TZ })
    expect(days.map(d => d.date)).toEqual(['2027-02-14', '2027-02-15'])
  })

  it('books nothing once caught up', () => {
    expect(daysToBook({ reservations: res('2027-02-15'), lastOpen: '2027-02-15', today: '2026-12-17', timezone: TZ }).days).toEqual([])
  })

  it('books nothing with no reservation to start from', () => {
    expect(daysToBook({ reservations: [], lastOpen: '2027-02-15', today: '2026-12-17', timezone: TZ }).days).toEqual([])
  })

  it('never books today or before', () => {
    const { days } = daysToBook({ reservations: res('2026-12-01'), lastOpen: '2026-12-20', today: '2026-12-17', timezone: TZ })
    expect(days[0]?.date).toBe('2026-12-18')
  })

  it('stops at the backstop', () => {
    const { days } = daysToBook({ reservations: res('2027-01-01'), lastOpen: '2027-02-15', today: '2026-12-17', timezone: TZ })
    expect(days).toHaveLength(MAX_DAYS_PER_RUN)
  })

  it('books 1:30 PM from March 14, 2027, when the clocks go forward', () => {
    const { days, skipped } = daysToBook({ reservations: res('2027-03-12'), lastOpen: '2027-03-15', today: '2027-01-14', timezone: TZ })
    expect(days.map(d => [d.date, d.rule.prefer])).toEqual([['2027-03-13', ['12:08', '12:00', '12:17']], ['2027-03-14', ['13:30']], ['2027-03-15', ['13:30']]])
    expect(skipped).toEqual([])
  })
})

describe('isDaylightTime', () => {
  it('knows when the clocks go forward in 2027', () => {
    expect(isDaylightTime('2027-03-13', TZ)).toBe(false)
    expect(isDaylightTime('2027-03-14', TZ)).toBe(true)
    expect(isDaylightTime('2027-11-07', TZ)).toBe(false)
  })
})

describe('pickTeeTime', () => {
  const t = (time: string, players = 4) => ({ time, players })
  it('takes 12:08 first, then 12:00, then 12:17', () => {
    expect(pickTeeTime([t('12:00'), t('12:08'), t('12:17')], WINTER_RULE)).toBe('12:08')
    expect(pickTeeTime([t('12:17'), t('12:00')], WINTER_RULE)).toBe('12:00')
    expect(pickTeeTime([t('12:25'), t('12:17')], WINTER_RULE)).toBe('12:17')
  })
  it('then the earliest from 12:00 to 12:35', () => {
    expect(pickTeeTime([t('12:42'), t('12:34'), t('12:25')], WINTER_RULE)).toBe('12:25')
  })
  it('skips the day with nothing in range (Feb 15, 2027)', () => {
    expect(pickTeeTime([t('10:17'), t('13:08')], WINTER_RULE)).toBeNull()
  })
  it('takes only 1:30 PM in summer', () => {
    expect(pickTeeTime([t('13:25'), t('13:30'), t('13:34')], SUMMER_RULE as BookingRule)).toBe('13:30')
    expect(pickTeeTime([t('13:25'), t('13:34')], SUMMER_RULE as BookingRule)).toBeNull()
  })
  it('needs four places free', () => {
    expect(pickTeeTime([t('12:08', 3), t('12:17')], WINTER_RULE)).toBe('12:17')
  })
})

describe('parsePortalTime', () => {
  it('reads the club’s tee time', () => {
    expect(parsePortalTime('2027-02-13T12:08:00')).toEqual({ date: '2027-02-13', time: '12:08' })
    expect(parsePortalTime('12:08 PM')).toBeNull()
  })
})

describe('eventStep', () => {
  const booked = { date: '2027-02-13', time: '12:08', confirmation: '684515999' }
  const ev = (over: Partial<DayEvent> = {}): DayEvent => ({ id: 'e1', tee_time: '12:08:00', actual_tee_time: null, confirmed_with_course: false, ...over })

  it('creates an event on an empty day', () => {
    expect(eventStep(booked, [])).toEqual({ kind: 'create' })
  })
  it('confirms the day’s one event, at the time booked', () => {
    expect(eventStep(booked, [ev()])).toEqual({ kind: 'confirm', eventId: 'e1', actualTeeTime: null })
    expect(eventStep({ ...booked, time: '12:17' }, [ev()])).toEqual({ kind: 'confirm', eventId: 'e1', actualTeeTime: '12:17' })
  })
  it('leaves an event already confirmed at that time', () => {
    expect(eventStep(booked, [ev({ confirmed_with_course: true })])).toEqual({ kind: 'already', eventId: 'e1' })
  })
  it('leaves several events to Greg unless one is at that time', () => {
    expect(eventStep(booked, [ev({ tee_time: '12:00:00' }), ev({ id: 'e2', tee_time: '12:25:00' })]).kind).toBe('leave')
    expect(eventStep(booked, [ev({ tee_time: '12:00:00' }), ev({ id: 'e2' })])).toEqual({ kind: 'confirm', eventId: 'e2', actualTeeTime: null })
  })
})

describe('reservationsToCatchUp', () => {
  const r = (date: string, time = '12:08', confirmation = date.replace(/-/g, '')) => ({ date, time, confirmation })
  it('adds the reservations after the calendar’s last event (Feb 5–13, 2027)', () => {
    const { add } = reservationsToCatchUp([r('2027-02-03'), r('2027-02-04'), r('2027-02-05', '12:17'), r('2027-02-13')], '2027-02-04', '2026-12-17')
    expect(add).toEqual([
      { date: '2027-02-05', time: '12:17', confirmation: '20270205' },
      { date: '2027-02-13', time: '12:08', confirmation: '20270213' },
    ])
  })
  it('leaves a date with two reservations to Greg', () => {
    const { add, unclear } = reservationsToCatchUp([r('2027-02-06'), r('2027-02-06', '12:17', '2')], '2027-02-04', '2026-12-17')
    expect(add).toEqual([])
    expect(unclear).toEqual(['2027-02-06'])
  })
  it('never adds a past date, and adds from today with no events at all', () => {
    expect(reservationsToCatchUp([r('2026-12-16'), r('2026-12-17')], null, '2026-12-17').add.map(x => x.date)).toEqual(['2026-12-17'])
  })
})

// Greg's group days (2026-12-18): four foursomes at consecutive tee times,
// about twice a month, the first at 12:00 or 12:08 in winter, 1–2 PM in summer.
describe('group days', () => {
  const winter = { ...WINTER_GROUP, held: [] as string[] }
  const free = (...times: string[]) => times.map(time => ({ time, players: 4 }))

  it('reads Greg’s list: real dates, once each, in order', () => {
    expect(parseGroupDays(['2027-03-05', '2027-02-19', '2027-03-05'])).toEqual(['2027-02-19', '2027-03-05'])
    expect(parseGroupDays(['2027-02-30'])).toBeNull()
    expect(parseGroupDays('2027-02-19')).toBeNull()
    expect(parseGroupDays([])).toEqual([])
  })

  it('books a listed date as a group, not a single foursome, once it opens', () => {
    const { days } = daysToBook({ reservations: res('2027-02-17'), lastOpen: '2027-02-19', today: '2026-12-21', timezone: TZ, groupDays: ['2027-02-19', '2027-03-05'] })
    expect(days.map(d => [d.date, d.group?.foursomes ?? 1])).toEqual([['2027-02-19', 4], ['2027-02-18', 1]])
    expect(days[0]?.group).toMatchObject({ firstFrom: '12:00', firstTo: '12:08', held: [] })
  })

  it('tops up a group date that holds fewer than four, even before the latest reservation', () => {
    const reservations = [{ date: '2027-02-19', time: '12:00' }, { date: '2027-02-19', time: '12:08' }, { date: '2027-02-20', time: '12:08' }]
    const { days } = daysToBook({ reservations, lastOpen: '2027-02-20', today: '2026-12-22', timezone: TZ, groupDays: ['2027-02-19'] })
    expect(days).toHaveLength(1)
    expect(days[0]?.group?.held).toEqual(['12:00', '12:08'])
  })

  it('leaves a group date that already holds four, and one that has passed', () => {
    const four = ['12:00', '12:08', '12:17', '12:25'].map(time => ({ date: '2027-02-19', time }))
    expect(daysToBook({ reservations: four, lastOpen: '2027-02-19', today: '2026-12-21', timezone: TZ, groupDays: ['2027-02-19'] }).days).toEqual([])
    expect(daysToBook({ reservations: res('2027-02-19'), lastOpen: '2027-02-19', today: '2027-02-19', timezone: TZ, groupDays: ['2027-02-19'] }).days).toEqual([])
  })

  it('uses summer’s 1–2 PM window from March 14', () => {
    const { days } = daysToBook({ reservations: res('2027-03-18'), lastOpen: '2027-03-19', today: '2027-01-18', timezone: TZ, groupDays: ['2027-03-19'] })
    expect(days[0]?.group).toMatchObject(SUMMER_GROUP)
  })

  it('picks four in a row starting at 12:00 or 12:08', () => {
    expect(pickGroupTimes(free('11:51', '12:00', '12:08', '12:17', '12:25', '12:34'), winter)).toEqual({ block: ['12:00', '12:08', '12:17', '12:25'], add: ['12:00', '12:08', '12:17', '12:25'] })
    // 12:00 taken: start at 12:08.
    expect(pickGroupTimes(free('11:51', '12:08', '12:17', '12:25', '12:34'), winter)?.block).toEqual(['12:08', '12:17', '12:25', '12:34'])
  })

  it('never starts before 12:00 or after 12:08 in winter', () => {
    expect(pickGroupTimes(free('11:43', '11:51', '12:17', '12:25', '12:34', '12:42'), winter)).toBeNull()
  })

  it('a taken tee time breaks the row: books as many in a row as are free', () => {
    // 12:17 is taken, so 12:00–12:08 is two in a row; 12:25 on isn't reachable from 12:00 or 12:08.
    expect(pickGroupTimes(free('12:00', '12:08', '12:25', '12:34', '12:42'), winter)?.block).toEqual(['12:00', '12:08'])
  })

  it('only whole foursomes count', () => {
    expect(pickGroupTimes([...free('12:00', '12:08', '12:25'), { time: '12:17', players: 2 }], winter)?.block).toEqual(['12:00', '12:08'])
  })

  it('keeps the tee times Greg holds in the block and adds next to them', () => {
    const held = { ...WINTER_GROUP, held: ['12:00', '12:08'] }
    expect(pickGroupTimes(free('12:17', '12:25', '12:34'), held)).toEqual({ block: ['12:00', '12:08', '12:17', '12:25'], add: ['12:17', '12:25'] })
    // Nothing free next to them: nothing to add.
    expect(pickGroupTimes(free('12:42', '12:51'), held)).toBeNull()
  })

  it('in summer, starts anywhere from 1 to 2 PM', () => {
    const summer = { ...SUMMER_GROUP, held: [] as string[] }
    expect(pickGroupTimes(free('12:51', '13:42', '13:51', '13:59', '14:08', '14:17'), summer)?.block).toEqual(['13:42', '13:51', '13:59', '14:08'])
  })

  it('puts each tee time of a group day on its own event', () => {
    const b = (time: string) => ({ date: '2027-02-19', time, confirmation: time.replace(':', '') })
    const times = ['12:00', '12:08', '12:17', '12:25']
    const ev = (id: string, tee: string, confirmed = false): DayEvent => ({ id, tee_time: `${tee}:00`, actual_tee_time: null, confirmed_with_course: confirmed })
    expect(eventStep(b('12:00'), [], { times })).toEqual({ kind: 'create' })
    // The day's own 12:08 event takes 12:08; another booking doesn't take it over.
    expect(eventStep(b('12:08'), [ev('e1', '12:08')], { times })).toEqual({ kind: 'confirm', eventId: 'e1', actualTeeTime: null })
    expect(eventStep(b('12:17'), [ev('e1', '12:08')], { times })).toEqual({ kind: 'create' })
    // An unconfirmed event at a time that wasn't booked is used for one that was.
    expect(eventStep(b('12:17'), [ev('e1', '12:08', true), ev('e2', '13:30')], { times })).toEqual({ kind: 'confirm', eventId: 'e2', actualTeeTime: '12:17' })
  })

  it('catches up every reservation of a group date', () => {
    const r = (time: string) => ({ date: '2027-02-19', time, confirmation: time.replace(':', '') })
    const { add, unclear } = reservationsToCatchUp([r('12:08'), r('12:00')], '2027-02-04', '2026-12-17', ['2027-02-19'])
    expect(add.map(x => x.time)).toEqual(['12:00', '12:08'])
    expect(unclear).toEqual([])
  })
})

// The clocks go back on Nov 7, 2027 (Greg, 2026-12-18): from then, winter's
// rules again, for the daily foursome and for group days.
describe('when the clocks go back (Nov 7, 2027)', () => {
  it('Nov 6 is still summer; Nov 7 on is winter', () => {
    expect(isDaylightTime('2027-11-06', TZ)).toBe(true)
    expect(isDaylightTime('2027-11-07', TZ)).toBe(false)
    expect(isDaylightTime('2027-11-12', TZ)).toBe(false)
  })
  it('books the daily foursome at 12:08 again', () => {
    const { days } = daysToBook({ reservations: res('2027-11-06'), lastOpen: '2027-11-08', today: '2027-09-08', timezone: TZ })
    expect(days.map(d => [d.date, d.rule.prefer[0]])).toEqual([['2027-11-07', '12:08'], ['2027-11-08', '12:08']])
  })
  it('starts a group day at 12:00 or 12:08 again', () => {
    const { days } = daysToBook({ reservations: res('2027-11-11'), lastOpen: '2027-11-12', today: '2027-09-13', timezone: TZ, groupDays: ['2027-11-12'] })
    expect(days[0]?.group).toMatchObject(WINTER_GROUP)
  })
})

// Aviara's members cancel all the time (Greg, 2026-12-26): every sync looks
// again at the dates that had nothing free.
describe('openDays', () => {
  const base = { lastOpen: '2027-02-24', today: '2026-12-26', timezone: TZ }
  const held = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => `2027-01-${String(from + i).padStart(2, '0')}`)

  it('is the dates before the latest reservation with nothing on them', () => {
    const days = openDays({ ...base, reservations: res('2026-12-30', '2026-12-31', ...held(1, 4), ...held(6, 10)), eventDates: [] })
    expect(days.map(d => d.date)).toEqual(['2027-01-05'])
    expect(days[0]?.rule).toEqual(WINTER_RULE)
  })
  it('leaves a date with an event, scheduled or cancelled, and a group date', () => {
    const reservations = res('2026-12-30', '2026-12-31', ...held(1, 4), '2027-01-09')
    const days = openDays({ ...base, reservations, eventDates: ['2027-01-05', '2027-01-06'], groupDays: ['2027-01-08'] })
    expect(days.map(d => d.date)).toEqual(['2027-01-07'])
  })
  it('leaves the next three days: the club could no longer be told of open places', () => {
    const days = openDays({ ...base, reservations: res('2027-01-01'), eventDates: [] })
    expect(days.map(d => d.date)).toEqual(['2026-12-30', '2026-12-31'])
  })
  it('never overlaps the dates daysToBook gives, and needs a reservation to start from', () => {
    const reservations = res('2027-02-20')
    const after = daysToBook({ ...base, reservations }).days.map(d => d.date)
    const open = openDays({ ...base, reservations, eventDates: [] }).map(d => d.date)
    expect(open.filter(d => after.includes(d))).toEqual([])
    expect(openDays({ ...base, reservations: [], eventDates: [] })).toEqual([])
  })
})

describe('a date cancelled on the calendar', () => {
  it('is not booked again, as a single foursome or a group', () => {
    const { days } = daysToBook({
      reservations: [{ date: '2027-02-19', time: '12:00' }, { date: '2027-02-21', time: '12:08' }],
      lastOpen: '2027-02-23', today: '2026-12-26', timezone: TZ,
      groupDays: ['2027-02-19'], cancelled: ['2027-02-19', '2027-02-22'],
    })
    expect(days.map(d => d.date)).toEqual(['2027-02-23'])
  })
})
