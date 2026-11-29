// Importing Aviara's confirmed tee times from a CSV (Greg, 2026-11-28), and
// moving existing bookings onto them. Pure, so it's tested.
//
// Greg books at Aviara through their portal, exports the table as CSV and
// uploads it on Admin → Calendar. Each row becomes an event at Aviara's exact
// tee time, confirmed with the course. Rows already on the calendar (same
// venue, date and tee time) are skipped, so the whole table can be uploaded
// again after adding bookings.
//
// GHL only takes tee times in 5-minute steps, so an existing booking for 12:08
// is stored as 12:05 or 12:10. Each booked tee time is moved to the nearest
// imported tee time on the same day within MATCH_TOLERANCE_MINUTES (7, Greg).
// Ties go to the earlier tee time. A booking with nothing within 7 minutes is
// left for Greg to place; a tee time matched with more players than its
// foursomes hold is flagged. These corrections send members no notice (Greg).

import { FOURSOME } from './rules'

export const MATCH_TOLERANCE_MINUTES = 7

export interface ImportedTeeTime {
  /** 'YYYY-MM-DD' */
  date: string
  /** 'HH:MM:SS' — Aviara's exact time */
  teeTime: string
  foursomes: number
}

export interface BookedTeeTime {
  /** Identifies the booked group (venue + date + stored tee time). */
  key: string
  date: string
  /** As stored, rounded to 5 minutes by GHL. */
  teeTime: string
  players: number
}

export interface Match {
  booked: BookedTeeTime
  /** Index into the imported list, or null when nothing is within tolerance. */
  importedIndex: number | null
  minutesOff: number | null
}

export interface Overflow {
  importedIndex: number
  players: number
  slots: number
}

export function minutesOfDay(time: string): number {
  const [h = '0', m = '0'] = time.split(':')
  return Number(h) * 60 + Number(m)
}

/** Each booked tee time paired with the nearest imported one the same day, within tolerance. */
export function matchBookings(
  imported: readonly ImportedTeeTime[],
  booked: readonly BookedTeeTime[],
  toleranceMinutes = MATCH_TOLERANCE_MINUTES,
): Match[] {
  return booked.map(b => {
    let best: { index: number; diff: number; time: number } | null = null
    imported.forEach((row, index) => {
      if (row.date !== b.date) return
      const time = minutesOfDay(row.teeTime)
      const diff = Math.abs(time - minutesOfDay(b.teeTime))
      if (diff > toleranceMinutes) return
      if (!best || diff < best.diff || (diff === best.diff && time < best.time)) best = { index, diff, time }
    })
    const found = best as { index: number; diff: number } | null
    return { booked: b, importedIndex: found ? found.index : null, minutesOff: found ? found.diff : null }
  })
}

/** Imported tee times matched with more players than their foursomes hold. */
export function overflows(imported: readonly ImportedTeeTime[], matches: readonly Match[]): Overflow[] {
  const players = new Map<number, number>()
  for (const m of matches) {
    if (m.importedIndex === null) continue
    players.set(m.importedIndex, (players.get(m.importedIndex) ?? 0) + m.booked.players)
  }
  const out: Overflow[] = []
  for (const [index, count] of players) {
    const slots = (imported[index]?.foursomes ?? 1) * FOURSOME
    if (count > slots) out.push({ importedIndex: index, players: count, slots })
  }
  return out.sort((a, b) => a.importedIndex - b.importedIndex)
}

// ---- CSV ----------------------------------------------------------------------

/**
 * Rows of a CSV file: commas, quoted fields (with "" for a quote), CRLF or LF.
 * Blank lines are dropped. A byte-order mark is ignored.
 */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  const src = text.replace(/^﻿/, '')
  for (let i = 0; i < src.length; i++) {
    const ch = src[i]
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++ } else quoted = false
      } else field += ch
      continue
    }
    if (ch === '"') quoted = true
    else if (ch === ',') { row.push(field); field = '' }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++
      row.push(field)
      if (row.some(f => f.trim() !== '')) rows.push(row)
      row = []
      field = ''
    } else field += ch
  }
  row.push(field)
  if (row.some(f => f.trim() !== '')) rows.push(row)
  return rows
}

/**
 * A clock time in the forms portals export — "12:08", "12:08 PM", "1:30pm",
 * "13:30:00" — as 'HH:MM:SS', or null.
 */
export function parseClock(value: string): string | null {
  const m = /^\s*(\d{1,2}):(\d{2})(?::\d{2})?\s*([ap]\.?m\.?)?\s*$/i.exec(value)
  if (!m) return null
  let h = Number(m[1])
  const min = Number(m[2])
  const suffix = m[3]?.toLowerCase().replace(/\./g, '')
  if (min > 59) return null
  if (suffix) {
    if (h < 1 || h > 12) return null
    if (suffix === 'pm' && h !== 12) h += 12
    if (suffix === 'am' && h === 12) h = 0
  } else if (h > 23) return null
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}:00`
}

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']

/**
 * A date in the forms portals export — "2027-01-20", "1/20/2027", "01/20/27",
 * "Jan 20, 2027", "Wednesday, January 20, 2027" — as 'YYYY-MM-DD', or null.
 * Slashed dates are read US-style (month first).
 */
export function parseDateCell(value: string): string | null {
  const v = value.trim()
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v)
  const us = /^(\d{1,2})\/(\d{1,2})\/(\d{2}|\d{4})$/.exec(v)
  const named = /([A-Za-z]{3,})\.?\s+(\d{1,2}),?\s+(\d{4})/.exec(v)
  let y: number, mo: number, d: number
  if (iso) { y = +iso[1]!; mo = +iso[2]!; d = +iso[3]! }
  else if (us) { mo = +us[1]!; d = +us[2]!; y = +us[3]!; if (y < 100) y += 2000 }
  else if (named) {
    mo = MONTHS.indexOf(named[1]!.slice(0, 3).toLowerCase()) + 1
    d = +named[2]!
    y = +named[3]!
    if (mo === 0) return null
  } else return null
  const date = new Date(Date.UTC(y, mo - 1, d))
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== mo - 1 || date.getUTCDate() !== d) return null
  return date.toISOString().slice(0, 10)
}
