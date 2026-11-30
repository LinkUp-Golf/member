'use client'

// Admin → Tee Sheet: what still has to be entered on the Captain venue's own
// tee sheet (Aviara's), and what already has been. Each change stays, and is
// reminded about, until it's marked Done. Rules: src/lib/tee-sheet/todo.ts.

import { useCallback, useEffect, useState } from 'react'
import { AdminPageHeader, AdminButton } from '@/components/admin/AdminUI'
import { formatTeeTime } from '@/lib/utils'
import type { SheetGroup, SheetItem } from '@/lib/tee-sheet/todo'

interface Venue { course_id: string; name: string; groups: SheetGroup[] }

const REFRESH_MS = 60_000

function fmtDate(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
}

const CHIP: Record<SheetItem['action'], { label: string; tone: string }> = {
  add:          { label: 'Add',    tone: 'bg-green-50 text-green-700' },
  remove:       { label: 'Remove', tone: 'bg-red-50 text-red-600' },
  move:         { label: 'Move',   tone: 'bg-yellow-50 text-yellow-700' },
  tell_host:    { label: 'Tell',   tone: 'bg-blue-50 text-blue-700' },
  tell_no_host: { label: 'Tell',   tone: 'bg-blue-50 text-blue-700' },
}

export default function AdminTeeSheetPage() {
  const [venues, setVenues] = useState<Venue[] | null>(null)
  const [open, setOpen] = useState(0)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [showEntered, setShowEntered] = useState(false)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/tee-sheet', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Could not load the list')
      setVenues(json.venues)
      setOpen(json.open)
      setError(null)
    } catch (e) {
      // Never leave an old list up as if it were current.
      setVenues(null)
      setError(e instanceof Error ? e.message : 'Could not load the list')
    }
  }, [])

  useEffect(() => {
    void load()
    const t = setInterval(() => { void load() }, REFRESH_MS)
    return () => clearInterval(t)
  }, [load])

  async function send(id: string, url: string, init: RequestInit) {
    setBusy(id)
    setNotice(null)
    try {
      const res = await fetch(url, init)
      const json = await res.json().catch(() => ({}))
      if (!res.ok) setNotice(json.error ?? 'Could not save that. Nothing has been ticked off.')
    } catch {
      setNotice('Could not reach the app. Nothing has been ticked off.')
    }
    await load()
    setBusy(null)
  }

  const done = (item: SheetItem) =>
    send(item.id, '/api/admin/tee-sheet', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ item_id: item.id }),
    })

  const undo = (eventId: string, key: string) =>
    send(`${eventId}|${key}`, `/api/admin/tee-sheet?event_id=${eventId}&key=${encodeURIComponent(key)}`, { method: 'DELETE' })

  return (
    <div className="p-4 sm:p-8">
      <AdminPageHeader
        title="Tee Sheet"
        description="Changes to enter on the club's own tee sheet. Mark each one Done once it's there."
        action={
          <AdminButton variant="ghost" label={showEntered ? 'Hide entered' : 'Show entered'} onClick={() => setShowEntered(v => !v)} />
        }
      />

      {notice && (
        <div role="alert" className="mb-4 max-w-3xl rounded-xl border border-yellow-200 bg-yellow-50 px-4 py-3 text-sm text-yellow-800">{notice}</div>
      )}

      {error ? (
        <div role="alert" className="max-w-3xl rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}{' '}
          <button type="button" className="underline" onClick={() => void load()}>Try again</button>
        </div>
      ) : !venues ? (
        <p className="text-sm text-gray-400">Loading…</p>
      ) : (
        <div className="max-w-3xl space-y-8">
          <p className={`text-sm font-medium ${open ? 'text-red-600' : 'text-green-700'}`}>
            {open ? `${open} ${open === 1 ? 'change' : 'changes'} to enter` : 'Everything is entered.'}
          </p>
          {venues.map(v => {
            const groups = v.groups.filter(g => g.items.length || showEntered)
            return (
              <section key={v.course_id}>
                <h2 className="mb-3 text-lg font-semibold text-gray-900">{v.name}</h2>
                <div className="space-y-3">
                  {groups.map(g => (
                    <div key={g.event_id} className="rounded-2xl border border-gray-100 bg-white p-4 shadow-sm">
                      <h3 className="font-medium text-gray-900">{fmtDate(g.date)}, {formatTeeTime(g.time).toUpperCase()}</h3>
                      <ul className="mt-2 divide-y divide-gray-50">
                        {g.items.map(i => (
                          <li key={i.id} className="flex items-center gap-3 py-2">
                            <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${CHIP[i.action].tone}`}>{CHIP[i.action].label}</span>
                            <span className="min-w-0 flex-1 break-words text-sm text-gray-800">
                              {i.action === 'add' ? i.name : i.text}
                            </span>
                            <AdminButton size="sm" label={busy === i.id ? 'Saving…' : 'Done'} disabled={busy !== null} onClick={() => void done(i)} />
                          </li>
                        ))}
                      </ul>
                      {g.entered.length > 0 && (
                        <p className="mt-2 text-xs text-gray-500">
                          Entered:{' '}
                          {g.entered.map((p, n) => (
                            <span key={p.key}>
                              {n > 0 && '; '}
                              {p.name}
                              {showEntered && (
                                <button
                                  type="button"
                                  className="ml-1 underline disabled:opacity-50"
                                  disabled={busy !== null}
                                  aria-label={`${p.name} is not entered`}
                                  onClick={() => void undo(g.event_id, p.key)}
                                >
                                  not entered
                                </button>
                              )}
                            </span>
                          ))}
                        </p>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )
          })}
        </div>
      )}
    </div>
  )
}
