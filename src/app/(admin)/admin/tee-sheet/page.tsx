'use client'

// Admin → Tee Sheet: the syncs of a synced venue's own tee sheet (Aviara's)
// with the calendar. What the last one changed, what needs somebody, and
// connecting the Chrome extension that runs them. src/lib/tee-sheet.
// Also Greg's group days: dates the extension books four foursomes in a row.

import { useCallback, useEffect, useState } from 'react'
import { AdminPageHeader, AdminButton, AdminCard, Badge } from '@/components/admin/AdminUI'
import { formatRelativeTime, formatTeeTime } from '@/lib/utils'
import { changeText, type SheetChange, type SheetProblem } from '@/lib/tee-sheet/plan'

interface Sync {
  id: string
  mode: 'check' | 'enter'
  status: 'running' | 'done' | 'failed'
  changes: (SheetChange & { ok?: boolean; error?: string })[]
  pending: SheetChange[]
  problems: SheetProblem[]
  reservations: number
  error: string | null
  started_at: string
  finished_at: string | null
}

const REFRESH_MS = 60_000

const ERRORS: Record<string, string> = {
  signed_out: 'Signed out of the Aviara portal. Sign in there in Chrome, leave that tab open, and try again from the extension.',
  blocked: 'The Aviara portal refused the request or asked for a check. Open it in Chrome and see what it says.',
  unreadable: 'The Aviara portal’s pages could not be read. They may have changed.',
}
const errorText = (e: string | null) => ERRORS[e ?? ''] ?? 'It stopped unexpectedly.'

function when(x: { date: string; time: string }): string {
  const day = new Date(`${x.date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' })
  return `${day}, ${formatTeeTime(x.time).toUpperCase()}`
}

function longDay(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

// Saved as soon as a date is added or removed.
function GroupDays({ dates, onSaved }: { dates: string[]; onSaved: (dates: string[]) => void }) {
  const [adding, setAdding] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const today = new Date().toLocaleDateString('en-CA') // the computer's own date, YYYY-MM-DD

  async function save(next: string[]) {
    setBusy(true)
    setError(null)
    try {
      const res = await fetch('/api/admin/tee-sheet', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ group_days: next }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Could not save that')
      onSaved(json.group_days)
      setAdding('')
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save that')
    } finally {
      setBusy(false)
    }
  }

  return (
    <AdminCard title="Group days (4 foursomes)">
      <p className="text-sm text-gray-600">
        On these dates the extension books four foursomes at tee times in a row, as soon as Aviara opens the date (60 days ahead): starting at
        12:00 or 12:08 in winter, between 1:00 and 2:00 PM from March 14. Your daily foursome is one of the four. If four in a row aren’t free,
        it books as many in a row as it can, emails you, and adds the rest next to them when they come free.
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-2">
        <input
          type="date"
          aria-label="Group day to add"
          value={adding}
          min={today}
          onChange={e => setAdding(e.target.value)}
          className="rounded-xl border border-gray-200 px-3 py-2 text-sm"
        />
        <AdminButton label="Add date" disabled={busy || !adding || dates.includes(adding)} onClick={() => void save([...dates, adding])} />
      </div>
      {error && <p role="alert" className="mt-2 text-sm text-red-600">{error}</p>}
      {dates.length === 0 ? (
        <p className="mt-3 text-sm text-gray-500">No group days yet.</p>
      ) : (
        <ul className="mt-3 divide-y divide-gray-50">
          {dates.map(d => (
            <li key={d} className={`flex items-center gap-3 py-2 text-sm ${d < today ? 'text-gray-400' : 'text-gray-800'}`}>
              <span className="flex-1">{longDay(d)}{d < today ? ' (past)' : ''}</span>
              <button type="button" disabled={busy} className="text-xs text-red-600 underline disabled:opacity-50" onClick={() => void save(dates.filter(x => x !== d))}>
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}
    </AdminCard>
  )
}

function Lines({ items }: { items: { key: string; when: string; text: string; note?: string }[] }) {
  return (
    <ul className="divide-y divide-gray-50">
      {items.map(i => (
        <li key={i.key} className="py-2 text-sm text-gray-800 sm:flex sm:gap-3">
          <span className="block text-gray-500 sm:w-44 sm:flex-shrink-0">{i.when}</span>
          <span className="min-w-0 break-words">
            {i.text}
            {i.note && <span className="block text-xs text-red-600">{i.note}</span>}
          </span>
        </li>
      ))}
    </ul>
  )
}

export default function AdminTeeSheetPage() {
  const [data, setData] = useState<{ venue: string | null; connected: boolean; syncs: Sync[]; group_days: string[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [code, setCode] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/tee-sheet', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Could not load this page')
      setData(json)
      setError(null)
    } catch (e) {
      // Never leave an old result up as if it were current.
      setData(null)
      setError(e instanceof Error ? e.message : 'Could not load this page')
    }
  }, [])

  useEffect(() => {
    void load()
    const t = setInterval(() => { void load() }, REFRESH_MS)
    return () => clearInterval(t)
  }, [load])

  async function connection(method: 'POST' | 'DELETE') {
    if (method === 'DELETE' && !window.confirm('Disconnect the extension? Syncs stop until you connect it again.')) return
    if (method === 'POST' && data?.connected && !window.confirm('Make a new code? The extension stops syncing until you paste the new one in.')) return
    setBusy(true)
    try {
      const res = await fetch('/api/admin/tee-sheet', { method })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Could not save that')
      setCode(json.code ?? null)
      await load()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save that')
    } finally {
      setBusy(false)
    }
  }

  const last = data?.syncs[0]
  const done = data?.syncs.find(s => s.status === 'done')

  return (
    <div className="p-4 sm:p-8">
      <AdminPageHeader
        title="Tee Sheet"
        description={`${data?.venue ?? 'The club'}: its own tee sheet, kept in step with the calendar by the Chrome extension.`}
      />

      {error && (
        <div role="alert" className="mb-4 max-w-3xl rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}{' '}
          <button type="button" className="underline" onClick={() => void load()}>Try again</button>
        </div>
      )}
      {!data && !error && <p className="text-sm text-gray-400">Loading…</p>}

      {data && (
        <div className="max-w-3xl space-y-6">
          {last?.status === 'failed' && (
            <div role="alert" className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
              The last sync failed {formatRelativeTime(last.started_at)}. {errorText(last.error)}
            </div>
          )}

          <AdminCard title="Needs you">
            {!done ? (
              <p className="text-sm text-gray-500">No sync has run yet.</p>
            ) : done.pending.length + done.problems.length === 0 ? (
              <p className="text-sm text-green-700">Nothing. The tee sheet matched the calendar {formatRelativeTime(done.finished_at ?? done.started_at)}.</p>
            ) : (
              <>
                <p className="mb-2 text-xs text-gray-500">As of the sync {formatRelativeTime(done.finished_at ?? done.started_at)}.</p>
                <Lines
                  items={[
                    ...done.pending.map((c, n) => ({ key: `c${n}`, when: when(c), text: changeText(c), note: c.manual ? 'Several foursomes that day: yours to enter' : 'Not entered yet' })),
                    ...done.problems.map((p, n) => ({ key: `p${n}`, when: when(p), text: p.text })),
                  ]}
                />
              </>
            )}
          </AdminCard>

          <GroupDays dates={data.group_days} onSaved={dates => setData(d => (d ? { ...d, group_days: dates } : d))} />

          <AdminCard title="Recent syncs">
            {data.syncs.length === 0 && <p className="text-sm text-gray-500">None yet.</p>}
            {data.syncs.map(s => (
              <details key={s.id} className="border-b border-gray-50 py-2 last:border-0">
                <summary className="flex cursor-pointer items-center gap-2 text-sm text-gray-700">
                  <span className="flex-1">
                    {new Date(s.started_at).toLocaleString('en-US', { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}
                    {s.mode === 'enter' && s.status === 'done' && `, ${s.changes.filter(c => c.ok).length} changed`}
                  </span>
                  <Badge
                    label={s.status === 'done' ? (s.mode === 'enter' ? 'Synced' : 'Checked') : s.status === 'failed' ? 'Failed' : 'Not finished'}
                    colour={s.status === 'done' ? 'green' : s.status === 'failed' ? 'red' : 'yellow'}
                  />
                </summary>
                {s.changes.length > 0 ? (
                  <Lines
                    items={s.changes.map((c, n) => ({
                      key: `${n}`,
                      when: when(c),
                      text: changeText(c),
                      note: c.ok ? undefined : c.error ?? 'Not known whether this was entered',
                    }))}
                  />
                ) : (
                  <p className="py-2 text-xs text-gray-500">
                    {s.status === 'failed' ? errorText(s.error) : `${s.reservations} reservations read, nothing changed.`}
                  </p>
                )}
              </details>
            ))}
          </AdminCard>

          <AdminCard title="Chrome extension">
            <p className="text-sm text-gray-600">
              {data.connected ? 'Connected.' : 'Not connected.'} A code made here goes into the extension. Making a new one stops the old one.
            </p>
            {code && (
              <>
                <p className="mt-3 select-all break-all rounded-xl bg-gray-50 px-3 py-2 font-mono text-sm text-gray-800">{code}</p>
                <p className="mt-1 text-xs text-gray-500">Shown once. Copy it into the extension now.</p>
              </>
            )}
            <div className="mt-3 flex gap-2">
              <AdminButton label={data.connected ? 'Make a new code' : 'Connect'} disabled={busy} onClick={() => void connection('POST')} />
              {data.connected && <AdminButton variant="ghost" label="Disconnect" disabled={busy} onClick={() => void connection('DELETE')} />}
            </div>
          </AdminCard>
        </div>
      )}
    </div>
  )
}
