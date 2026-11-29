import { describe, it, expect } from 'vitest'
import {
  matchBookings,
  overflows,
  parseClock,
  parseCsv,
  parseDateCell,
  readTeeTimeRows,
  type BookedTeeTime,
  type ImportedTeeTime,
} from '@/lib/events/import'

const D = '2027-01-20'
const imp = (teeTime: string, foursomes = 1, date = D): ImportedTeeTime => ({ date, teeTime, foursomes })
const bk = (teeTime: string, players = 1, date = D): BookedTeeTime => ({ key: `${date} ${teeTime}`, date, teeTime, players })

describe('matchBookings', () => {
  it('moves a GHL-rounded booking to Aviara’s exact time', () => {
    const [a, b] = matchBookings([imp('12:08:00')], [bk('12:05:00'), bk('12:10:00')])
    expect(a).toMatchObject({ importedIndex: 0, minutesOff: 3 })
    expect(b).toMatchObject({ importedIndex: 0, minutesOff: 2 })
  })

  it('sends each booking to the nearest tee time that day', () => {
    const imported = [imp('12:08:00'), imp('12:17:00')]
    const m = matchBookings(imported, [bk('12:10:00'), bk('12:15:00')])
    expect(m.map(x => x.importedIndex)).toEqual([0, 1])
  })

  it('breaks a tie toward the earlier tee time', () => {
    const m = matchBookings([imp('12:20:00'), imp('12:10:00')], [bk('12:15:00')])
    expect(m[0]!.importedIndex).toBe(1) // 12:10
  })

  it('leaves a booking unmatched beyond 7 minutes or on another day', () => {
    expect(matchBookings([imp('12:08:00')], [bk('12:16:00')])[0]!.importedIndex).toBeNull()
    expect(matchBookings([imp('12:08:00')], [bk('12:15:00')])[0]!.importedIndex).toBe(0) // 7 exactly
    expect(matchBookings([imp('12:08:00', 1, '2027-01-21')], [bk('12:10:00')])[0]!.importedIndex).toBeNull()
  })
})

describe('overflows', () => {
  it('flags a tee time matched with more players than its foursomes hold', () => {
    const imported = [imp('12:08:00'), imp('12:17:00', 2)]
    const m = matchBookings(imported, [bk('12:05:00', 3), bk('12:10:00', 2), bk('12:15:00', 6)])
    expect(overflows(imported, m)).toEqual([{ importedIndex: 0, players: 5, slots: 4 }])
  })
})

describe('parseCsv', () => {
  it('reads quoted fields, escaped quotes, CRLF and blank lines', () => {
    const text = '﻿Date,Time,Note\r\n"Jan 20, 2027",12:08 PM,"Greg ""host"""\r\n\r\n1/21/2027,1:30 PM,\n'
    expect(parseCsv(text)).toEqual([
      ['Date', 'Time', 'Note'],
      ['Jan 20, 2027', '12:08 PM', 'Greg "host"'],
      ['1/21/2027', '1:30 PM', ''],
    ])
  })
})

describe('readTeeTimeRows', () => {
  it('reads Aviara’s export: date and time in one cell, one row per foursome', () => {
    const csv = [
      '"Day, date and time",Venue,Players',
      '"Wed, Jan 20, 2027 - 12:08 PM",Aviara Golf Club,4',
      '"Fri, Jan 15, 2027 - 12:25 PM",Aviara Golf Club,4',
      '"Fri, Jan 15, 2027 - 12:17 PM",Aviara Golf Club,4',
      '"Sat, Jan 09, 2027 - 12:08 PM",Aviara Golf Club,4',
      'not a booking,,',
    ].join('\n')
    const read = readTeeTimeRows(parseCsv(csv))
    expect(read.teeTimes).toEqual([
      { date: '2027-01-09', teeTime: '12:08:00', foursomes: 1 },
      { date: '2027-01-15', teeTime: '12:17:00', foursomes: 1 },
      { date: '2027-01-15', teeTime: '12:25:00', foursomes: 1 },
      { date: '2027-01-20', teeTime: '12:08:00', foursomes: 1 },
    ])
    expect(read.unreadable).toEqual([{ line: 6, text: 'not a booking, , ' }])
    expect(read.venues).toEqual(['Aviara Golf Club'])
  })

  it('reads separate Date and Time columns, and adds up repeated rows', () => {
    const csv = 'Date,Time,Players\n1/20/2027,12:08 PM,4\n1/20/2027,12:08 PM,4\n1/21/2027,1:30 PM,6'
    expect(readTeeTimeRows(parseCsv(csv)).teeTimes).toEqual([
      { date: '2027-01-20', teeTime: '12:08:00', foursomes: 2 },
      { date: '2027-01-21', teeTime: '13:30:00', foursomes: 2 },
    ])
  })
})

describe('parseClock', () => {
  it('reads the usual portal formats', () => {
    expect(parseClock('12:08 PM')).toBe('12:08:00')
    expect(parseClock('1:30pm')).toBe('13:30:00')
    expect(parseClock('12:15 AM')).toBe('00:15:00')
    expect(parseClock('13:30:00')).toBe('13:30:00')
    expect(parseClock('7:05 a.m.')).toBe('07:05:00')
    expect(parseClock('13:30 PM')).toBeNull()
    expect(parseClock('noon')).toBeNull()
  })
})

describe('parseDateCell', () => {
  it('reads ISO, US slashed and written-out dates', () => {
    expect(parseDateCell('2027-01-20')).toBe('2027-01-20')
    expect(parseDateCell('1/20/2027')).toBe('2027-01-20')
    expect(parseDateCell('01/20/27')).toBe('2027-01-20')
    expect(parseDateCell('Jan 20, 2027')).toBe('2027-01-20')
    expect(parseDateCell('Wednesday, January 20, 2027')).toBe('2027-01-20')
    expect(parseDateCell('2/30/2027')).toBeNull()
    expect(parseDateCell('soon')).toBeNull()
  })
})
