import { describe, it, expect } from 'vitest'
import { activityRows, addMonths, monthsBetween, sortActivity, type ActivityEvent } from '@/lib/hosts/activity'

const ev = (id: string, host: string, date: string, status = 'scheduled', tee = '12:00'): ActivityEvent => ({
  id, host_member_id: host, event_date: date, created_at: '2026-11-01T00:00:00Z', status, venue_name: 'Aviara', tee_time: tee, foursomes: 1,
})

describe('months', () => {
  it('lists every month in a range, across a year end', () => {
    expect(monthsBetween('2026-11', '2027-02')).toEqual(['2026-11', '2026-12', '2027-01', '2027-02'])
    expect(monthsBetween('2027-02', '2026-11')).toEqual([])
  })

  it('steps forward and back', () => {
    expect(addMonths('2026-12', 1)).toBe('2027-01')
    expect(addMonths('2027-01', -2)).toBe('2026-11')
  })
})

describe('activityRows', () => {
  const months = ['2026-11', '2026-12', '2027-01']
  const hosts = [{ member_id: 'jim', name: 'Jim' }, { member_id: 'ann', name: 'Ann' }]

  it('counts events by the month they are played in, not cancelled ones', () => {
    const rows = activityRows(hosts, [
      ev('1', 'jim', '2026-12-03'),
      ev('2', 'jim', '2026-12-20'),
      ev('3', 'jim', '2026-12-21', 'cancelled'),
      ev('4', 'jim', '2027-01-05'),
    ], months, '2026-12')
    const jim = rows.find(r => r.memberId === 'jim')!
    expect(jim.counts).toEqual({ '2026-11': 0, '2026-12': 2, '2027-01': 1 })
    expect(jim.total).toBe(3)
  })

  it('flags past and current months under two, never future ones', () => {
    const rows = activityRows(hosts, [ev('1', 'jim', '2026-12-03'), ev('2', 'jim', '2026-12-04')], months, '2026-12')
    expect(rows.find(r => r.memberId === 'jim')!.short).toEqual(['2026-11'])
    expect(rows.find(r => r.memberId === 'ann')!.short).toEqual(['2026-11', '2026-12'])
  })

  it('lists hosts who posted nothing, and anyone else who hosted, by name', () => {
    const rows = activityRows(hosts, [ev('1', 'zed', '2026-12-03')], months, '2026-12', id => (id === 'zed' ? 'Zed' : 'Member'))
    expect(rows.map(r => r.name)).toEqual(['Ann', 'Jim', 'Zed'])
  })

  it('ignores events outside the months shown', () => {
    const rows = activityRows(hosts, [ev('1', 'jim', '2027-03-01')], months, '2026-12')
    expect(rows.find(r => r.memberId === 'jim')!.total).toBe(0)
  })
})

describe('sortActivity', () => {
  const names: Record<string, string> = { jim: 'Jim', ann: 'Ann' }
  const nameOf = (id: string) => names[id] ?? ''
  const list = [ev('a', 'jim', '2026-12-10'), ev('b', 'ann', '2026-12-20'), ev('c', 'jim', '2026-11-05')]

  it('sorts by month and date', () => {
    expect(sortActivity(list, 'month', nameOf).map(e => e.id)).toEqual(['c', 'a', 'b'])
  })

  it('sorts by host, then date', () => {
    expect(sortActivity(list, 'host', nameOf).map(e => e.id)).toEqual(['b', 'c', 'a'])
  })
})
