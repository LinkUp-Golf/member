// Host activity: the events each host posted, by month (Greg, 2026-12-05).
// Pure, so it's tested; the screen is Admin → Hosts → Activity and the data
// comes from GET /api/admin/hosts/activity.
//
// Hosts are expected to post about two events a month. Falling short is a
// reason for Greg to talk to them, never an automatic change: nothing here
// acts on it. An event counts toward the month it is played in; cancelled
// events are listed but don't count. Turnout doesn't matter: getting members
// to sign up isn't the host's job (Greg).

export const EXPECTED_EVENTS_PER_MONTH = 2

export interface ActivityEvent {
  id: string
  host_member_id: string
  event_date: string // YYYY-MM-DD
  created_at: string // ISO, when it was posted
  status: string // 'scheduled' | 'cancelled' | ...
  venue_name: string
  tee_time: string
  foursomes: number
}

export interface ActivityHost {
  member_id: string
  name: string
}

export interface ActivityRow {
  memberId: string
  name: string
  /** Events counted per month ('YYYY-MM'). */
  counts: Record<string, number>
  /** Past or current months under the expected number. */
  short: string[]
  total: number
}

/** 'YYYY-MM' of a 'YYYY-MM-DD' date. */
export const monthOf = (date: string): string => date.slice(0, 7)

/** Every month from `from` to `to`, both 'YYYY-MM', inclusive. Empty if reversed. */
export function monthsBetween(from: string, to: string): string[] {
  const out: string[] = []
  let [y, m] = from.split('-').map(Number) as [number, number]
  const [ty, tm] = to.split('-').map(Number) as [number, number]
  while (y < ty || (y === ty && m <= tm)) {
    out.push(`${y}-${String(m).padStart(2, '0')}`)
    m += 1
    if (m > 12) { m = 1; y += 1 }
    if (out.length > 120) break
  }
  return out
}

/** The month `n` months after `month` ('YYYY-MM'); n may be negative. */
export function addMonths(month: string, n: number): string {
  const [y, m] = month.split('-').map(Number) as [number, number]
  const i = y * 12 + (m - 1) + n
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, '0')}`
}

/** Whether an event counts toward its host's month. */
export const counts = (e: Pick<ActivityEvent, 'status'>): boolean => e.status !== 'cancelled'

/**
 * One row per host: every host given (so a host with nothing posted shows as
 * zeros) plus anyone else who hosted an event in the range. Sorted by name.
 */
export function activityRows(
  hosts: readonly ActivityHost[],
  events: readonly ActivityEvent[],
  months: readonly string[],
  currentMonth: string,
  nameOf: (memberId: string) => string = () => 'Member',
): ActivityRow[] {
  const rows = new Map<string, ActivityRow>()
  const row = (memberId: string, name: string) => {
    let r = rows.get(memberId)
    if (!r) {
      r = { memberId, name, counts: Object.fromEntries(months.map(m => [m, 0])), short: [], total: 0 }
      rows.set(memberId, r)
    }
    return r
  }
  for (const h of hosts) row(h.member_id, h.name)
  for (const e of events) {
    const month = monthOf(e.event_date)
    if (!months.includes(month) || !counts(e)) continue
    const r = row(e.host_member_id, nameOf(e.host_member_id))
    r.counts[month] = (r.counts[month] ?? 0) + 1
    r.total += 1
  }
  for (const r of rows.values()) {
    r.short = months.filter(m => m <= currentMonth && (r.counts[m] ?? 0) < EXPECTED_EVENTS_PER_MONTH)
  }
  return [...rows.values()].sort((a, b) => a.name.localeCompare(b.name))
}

export type ActivitySort = 'month' | 'host'

/** The events list: by month (then date, tee time, host) or by host (then date). */
export function sortActivity<T extends ActivityEvent>(events: readonly T[], by: ActivitySort, nameOf: (memberId: string) => string): T[] {
  const byDate = (a: T, b: T) => a.event_date.localeCompare(b.event_date) || a.tee_time.localeCompare(b.tee_time)
  return [...events].sort((a, b) =>
    by === 'host'
      ? nameOf(a.host_member_id).localeCompare(nameOf(b.host_member_id)) || byDate(a, b)
      : monthOf(a.event_date).localeCompare(monthOf(b.event_date)) || byDate(a, b) || nameOf(a.host_member_id).localeCompare(nameOf(b.host_member_id)),
  )
}
