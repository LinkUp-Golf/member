'use client'

// Admin → Calendar → Copy other rounds: the switch-over's copy of every round
// ahead that isn't at a Captain venue (Aviara comes from its CSV import) onto
// the calendar. Preview first. API: POST /api/calendar/manage/copy.

import { useEffect, useState } from 'react'
import { AdminButton } from '@/components/admin/AdminUI'
import { formatTeeTime } from '@/lib/utils'

interface CopyPreview {
  events: { venue: string; date: string; tee_time: string; foursomes: number; price: number | null; host: string | null; from: string; players: number }[]
  skipped: { venue: string; date: string; reason: string }[]
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const fmtDate = (date: string) =>
  new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

export default function CalendarCopyDialog({ onClose, onSaved, onError }: {
  onClose: () => void
  onSaved: (msg: string) => void
  onError: (msg: string) => void
}) {
  const [preview, setPreview] = useState<CopyPreview | null>(null)
  const [busy, setBusy] = useState(true)

  async function send(commit: boolean) {
    setBusy(true)
    const res = await fetch('/api/calendar/manage/copy', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ commit }),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) return onError(json.error ?? 'Could not copy the rounds')
    if (!commit) return setPreview(json.preview)
    onSaved(`${plural(json.created, 'event')} created; ${plural(json.moved, 'player')} moved onto them`)
  }

  useEffect(() => { void send(false) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const players = preview?.events.reduce((n, e) => n + e.players, 0) ?? 0

  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center sm:items-center">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/30" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-label="Copy other rounds" className="relative max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-t-2xl bg-white p-5 sm:rounded-2xl">
        <h2 className="mb-2 text-lg font-semibold text-gray-900">Copy other rounds</h2>
        <p className="mb-3 text-xs text-gray-500">
          Every round from today on that isn’t at the Captain venue (Aviara comes from its CSV import): hosted rounds and booked
          tee times become events confirmed with the course, and everyone signed up moves with them. Unanswered invitations
          are left out. Nobody is notified. Rounds already copied aren’t copied again.
        </p>

        {!preview ? (
          <p className="text-sm text-gray-400">Reading the rounds…</p>
        ) : preview.events.length === 0 ? (
          <p className="text-sm text-gray-600">There are no rounds left to copy.</p>
        ) : (
          <div className="space-y-3 text-sm">
            <p className="font-medium text-gray-800">{plural(preview.events.length, 'event')} with {plural(players, 'player')} signed up.</p>
            {preview.skipped.length > 0 && (
              <div className="text-amber-800">
                Can’t be copied:
                <ul className="ml-4 list-disc">{preview.skipped.map((s, i) => <li key={i}>{s.venue}, {fmtDate(s.date)}: {s.reason}</li>)}</ul>
              </div>
            )}
            <div className="max-h-72 overflow-y-auto rounded-lg border border-gray-100">
              <table className="w-full text-left text-xs">
                <thead className="sticky top-0 bg-gray-50 text-gray-500">
                  <tr><th className="px-2 py-1.5">Date</th><th className="px-2 py-1.5">Time</th><th className="px-2 py-1.5">Venue</th><th className="px-2 py-1.5">Host</th><th className="px-2 py-1.5">Players</th><th className="px-2 py-1.5">From</th></tr>
                </thead>
                <tbody>
                  {preview.events.map((e, i) => (
                    <tr key={i} className="text-gray-700">
                      <td className="px-2 py-1">{fmtDate(e.date)}</td>
                      <td className="px-2 py-1">{formatTeeTime(e.tee_time)}</td>
                      <td className="px-2 py-1">{e.venue}</td>
                      <td className="px-2 py-1">{e.host ?? 'No host'}</td>
                      <td className="px-2 py-1">{e.players}</td>
                      <td className="px-2 py-1">{e.from}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}

        <div className="mt-4 flex justify-end gap-2">
          <AdminButton label="Close" variant="ghost" onClick={onClose} />
          <AdminButton
            label={busy ? 'Working…' : `Copy ${plural(preview?.events.length ?? 0, 'event')}`}
            disabled={busy || !preview || preview.events.length === 0}
            onClick={() => void send(true)}
          />
        </div>
      </div>
    </div>
  )
}
