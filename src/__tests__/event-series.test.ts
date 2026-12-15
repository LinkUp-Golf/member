import { describe, it, expect } from 'vitest'
import {
  AVIARA_SERIES_2027,
  isoWeekday,
  planSeries,
  seriesDates,
  seriesProblem,
  type SeriesRequest,
} from '@/lib/events/series'

const base: SeriesRequest = {
  courseId: 'aviara',
  startDate: '2027-01-20',
  endDate: '2027-01-26',
  teeTime: '12:08',
  foursomes: 1,
  price: 150,
  hostMemberId: 'greg',
}

describe('seriesDates', () => {
  it('lists every day inclusive', () => {
    expect(seriesDates('2027-01-20', '2027-01-22')).toEqual(['2027-01-20', '2027-01-21', '2027-01-22'])
  })

  it('keeps only the chosen weekdays', () => {
    expect(isoWeekday('2027-01-23')).toBe(6) // Saturday
    expect(seriesDates('2027-01-18', '2027-01-31', [6, 7])).toEqual(['2027-01-23', '2027-01-24', '2027-01-30', '2027-01-31'])
  })

  it('crosses the spring clock change without losing a day', () => {
    expect(seriesDates('2027-03-13', '2027-03-15')).toEqual(['2027-03-13', '2027-03-14', '2027-03-15'])
  })
})

describe('planSeries', () => {
  it('makes one event per date, tentative by default', () => {
    const planned = planSeries(base)
    expect(planned).toHaveLength(7)
    expect(planned[0]).toEqual({
      course_id: 'aviara', event_date: '2027-01-20', tee_time: '12:08:00',
      foursomes: 1, price: 150, host_member_id: 'greg', confirmed_with_course: false,
    })
  })

  it('confirms the events up to confirmedUntil', () => {
    const planned = planSeries({ ...base, confirmedUntil: '2027-01-22' })
    expect(planned.filter(p => p.confirmed_with_course).map(p => p.event_date)).toEqual(['2027-01-20', '2027-01-21', '2027-01-22'])
  })

  it('skips dates that already have the event, so a rerun adds nothing', () => {
    const existing = new Set(['2027-01-21 12:08:00'])
    expect(planSeries(base, existing).map(p => p.event_date)).not.toContain('2027-01-21')
    const all = new Set(planSeries(base).map(p => `${p.event_date} ${p.tee_time}`))
    expect(planSeries(base, all)).toEqual([])
  })

  it('refuses a bad request rather than guessing', () => {
    expect(seriesProblem({ ...base, endDate: '2027-01-19' })).toBe('end_before_start')
    expect(seriesProblem({ ...base, teeTime: '25:00' })).toBe('bad_tee_time')
    expect(seriesProblem({ ...base, teeTime: '00:08' })).toBe('night_tee_time')
    expect(seriesProblem({ ...base, foursomes: 0 })).toBe('bad_foursomes')
    expect(seriesProblem({ ...base, price: -1 })).toBe('bad_price')
    expect(seriesProblem({ ...base, endDate: '2030-01-01' })).toBe('too_long')
    expect(planSeries({ ...base, foursomes: 0 })).toEqual([])
  })
})

describe('the Aviara schedule', () => {
  it('starts on January 20, 2027, switches to 1:30 PM on March 14, ends November 1', () => {
    const [winter, rest] = AVIARA_SERIES_2027
    const a = planSeries({ ...base, ...winter })
    const b = planSeries({ ...base, ...rest })
    expect(a[0]!.event_date).toBe('2027-01-20')
    expect(a.at(-1)!.event_date).toBe('2027-03-13')
    expect(a.every(e => e.tee_time === '12:08:00')).toBe(true)
    expect(b[0]!.event_date).toBe('2027-03-14')
    expect(b.at(-1)!.event_date).toBe('2027-11-01')
    expect(b.every(e => e.tee_time === '13:30:00')).toBe(true)
    expect(a.length + b.length).toBe(53 + 233)
  })
})
