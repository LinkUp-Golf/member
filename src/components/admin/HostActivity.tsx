'use client'

// Admin → Hosts → Activity (Greg, 2026-12-05): how many events each host
// posted each month, with months under the expected two marked, and the
// events themselves, sorted by month or by host. Rules in
// src/lib/hosts/activity.ts; data from GET /api/admin/hosts/activity.
// Nothing here acts on a shortfall: it's for a conversation.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { AdminTable, AdminTr, AdminTd, Badge } from '@/components/admin/AdminUI'
import { errorMessage } from '@/lib/errors/error-message'
import {
  activityRows,
  addMonths,
  counts,
  EXPECTED_EVENTS_PER_MONTH,
  monthOf,
  monthsBetween,
  sortActivity,
  type ActivityEvent,
  type ActivityHost,
  type ActivitySort,
} from '@/lib/hosts/activity'

interface Data {
  from: string
  to: string
  current: string
  hosts: ActivityHost[]
  names: Record<string, string>
  events: ActivityEvent[]
}

const monthLabel = (m: string) =>
  new Date(`${m}-01T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', year: 'numeric', timeZone: 'UTC' })
const dateLabel = (d: string) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
const postedLabel = (iso: string) =>
  new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

export default function HostActivity({ onToast }: { onToast: (msg: string, ok?: boolean) => void }) {
  const [range, setRange] = useState<{ from: string; to: string } | null>(null)
  const [data, setData] = useState<Data | null>(null)
  const [loading, setLoading] = useState(true)
  const [sort, setSort] = useState<ActivitySort>('month')
  const [hostFilter, setHostFilter] = useState('')
  const [monthFilter, setMonthFilter] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const qs = range ? `?from=${range.from}&to=${range.to}` : ''
      const res = await fetch(`/api/admin/hosts/activity${qs}`)
      const json = await res.json().catch(() => ({}))
      if (res.ok) setData(json as Data)
      else onToast(errorMessage(json, 'Failed to load host activity.'), false)
    } catch {
      onToast('Failed to load host activity.', false)
    } finally {
      setLoading(false)
    }
  }, [range, onToast])

  useEffect(() => { void load() }, [load])

  const months = useMemo(() => (data ? monthsBetween(data.from, data.to) : []), [data])
  const nameOf = useCallback((id: string) => data?.names[id] ?? 'Member', [data])
  const rows = useMemo(
    () => (data ? activityRows(data.hosts, data.events, months, data.current, nameOf) : []),
    [data, months, nameOf],
  )
  const events = useMemo(() => {
    if (!data) return []
    const list = data.events.filter(e =>
      (!hostFilter || e.host_member_id === hostFilter) && (!monthFilter || monthOf(e.event_date) === monthFilter))
    return sortActivity(list, sort, nameOf)
  }, [data, hostFilter, monthFilter, sort, nameOf])

  const shift = (n: number) => data && setRange({ from: addMonths(data.from, n), to: addMonths(data.to, n) })

  if (loading && !data) return <div className="py-16 text-center text-sm text-gray-400">Loading…</div>
  if (!data) return null

  const pill = (active: boolean) =>
    `px-3 py-1.5 text-xs font-medium rounded-full transition-colors ${active ? 'bg-green-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-gray-500">
          Events posted per host, by the month they’re played in. This month and earlier ones under {EXPECTED_EVENTS_PER_MONTH} are
          marked. Cancelled events are listed but not counted.
        </p>
        <div className="flex gap-1">
          <button type="button" className={pill(false)} onClick={() => shift(-1)}>← Earlier</button>
          <button type="button" className={pill(false)} onClick={() => shift(1)}>Later →</button>
        </div>
      </div>

      <AdminTable headers={['Host', ...months.map(monthLabel), 'Total']} empty={rows.length ? undefined : 'No hosts yet.'}>
        {rows.map(r => (
          <AdminTr key={r.memberId}>
            <AdminTd className="font-medium text-gray-900 whitespace-nowrap">
              <button type="button" className="hover:underline" onClick={() => setHostFilter(f => (f === r.memberId ? '' : r.memberId))}>
                {r.name}
              </button>
            </AdminTd>
            {months.map(m => {
              const n = r.counts[m] ?? 0
              const short = r.short.includes(m)
              return (
                <AdminTd key={m} className={`text-center ${short ? 'bg-red-50 text-red-700 font-semibold' : ''}`}>
                  <span aria-label={short ? `${n}, under ${EXPECTED_EVENTS_PER_MONTH}` : String(n)}>{n}</span>
                </AdminTd>
              )
            })}
            <AdminTd className="text-center font-medium">{r.total}</AdminTd>
          </AdminTr>
        ))}
      </AdminTable>

      <div>
        <div className="mb-3 flex flex-wrap items-center gap-2">
          <h2 className="mr-2 text-sm font-semibold text-gray-700">Events</h2>
          <span className="text-xs text-gray-400">Sort by</span>
          <button type="button" className={pill(sort === 'month')} onClick={() => setSort('month')}>Month</button>
          <button type="button" className={pill(sort === 'host')} onClick={() => setSort('host')}>Host</button>
          <select
            aria-label="Host"
            value={hostFilter}
            onChange={e => setHostFilter(e.target.value)}
            className="ml-auto rounded-xl border border-gray-200 px-3 py-1.5 text-xs"
          >
            <option value="">All hosts</option>
            {rows.map(r => <option key={r.memberId} value={r.memberId}>{r.name}</option>)}
          </select>
          <select
            aria-label="Month"
            value={monthFilter}
            onChange={e => setMonthFilter(e.target.value)}
            className="rounded-xl border border-gray-200 px-3 py-1.5 text-xs"
          >
            <option value="">All months</option>
            {months.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
          </select>
        </div>
        <AdminTable headers={['Month', 'Date', 'Host', 'Venue', 'Foursomes', 'Posted', '']} empty={events.length ? undefined : 'No events here.'}>
          {events.map(e => (
            <AdminTr key={e.id}>
              <AdminTd className="whitespace-nowrap">{monthLabel(monthOf(e.event_date))}</AdminTd>
              <AdminTd className="whitespace-nowrap">{dateLabel(e.event_date)} · {e.tee_time}</AdminTd>
              <AdminTd className="whitespace-nowrap">{nameOf(e.host_member_id)}</AdminTd>
              <AdminTd>{e.venue_name}</AdminTd>
              <AdminTd className="text-center">{e.foursomes}</AdminTd>
              <AdminTd className="whitespace-nowrap text-gray-500">{postedLabel(e.created_at)}</AdminTd>
              <AdminTd>{counts(e) ? null : <Badge label="Cancelled" colour="gray" />}</AdminTd>
            </AdminTr>
          ))}
        </AdminTable>
      </div>
    </div>
  )
}
