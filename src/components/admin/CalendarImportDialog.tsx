'use client'

// Admin → Calendar → Import CSV: the club's booking table (Aviara's portal
// export), previewed and then created. Rows become events at the club's exact
// tee times, confirmed with the course; existing bookings within 7 minutes
// move onto them, silently. API: POST /api/calendar/manage/import. Rules:
// src/lib/events/import.ts.

import { useState } from 'react'
import { AdminButton } from '@/components/admin/AdminUI'
import { formatTeeTime } from '@/lib/utils'

interface ImportPreview {
  venue: string
  file_venues: string[]
  unreadable: { line: number; text: string }[]
  past_skipped: number
  events: {
    date: string
    tee_time: string
    foursomes: number
    already_on_calendar: boolean
    moved: { from: string; players: number; minutes_off: number | null }[]
  }[]
  unmatched: { date: string; tee_time: string; players: number }[]
  overflows: { date: string; tee_time: string; players: number; slots: number }[]
}

const field = 'mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-sm text-gray-800 focus:border-green-600 focus:outline-none'
const labelText = 'text-sm font-medium text-gray-700'
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`

function fmtDate(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

export default function CalendarImportDialog({ venues, onClose, onSaved, onError }: {
  venues: { id: string; name: string }[]
  onClose: () => void
  onSaved: (msg: string) => void
  onError: (msg: string) => void
}) {
  const [venue, setVenue] = useState(venues.find(v => /aviara/i.test(v.name))?.id ?? venues[0]?.id ?? '')
  const [csv, setCsv] = useState('')
  const [preview, setPreview] = useState<ImportPreview | null>(null)
  const [busy, setBusy] = useState(false)

  async function send(commit: boolean) {
    setBusy(true)
    const res = await fetch('/api/calendar/manage/import', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ course_id: venue, csv, commit }),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) return onError(json.error ?? 'Could not read that file')
    if (!commit) return setPreview(json.preview)
    onSaved(`${plural(json.created, 'event')} created; ${plural(json.seats_moved, 'booked player')} moved onto them`)
  }

  const toCreate = preview?.events.filter(e => !e.already_on_calendar).length ?? 0
  const movedPlayers = preview?.events.reduce((n, e) => n + e.moved.reduce((m, x) => m + x.players, 0), 0) ?? 0
  const venueMismatch =
    !!preview &&
    preview.file_venues.length > 0 &&
    !preview.file_venues.some(n => preview.venue.toLowerCase().includes(n.toLowerCase().replace(/\s*golf club$/, '')))

  return (
    <div className="popup-layer fixed inset-0 z-40 flex items-end justify-center sm:items-center">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/30" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-label="Import from CSV" className="popup-panel relative w-full max-w-2xl overflow-y-auto rounded-t-2xl bg-white p-5 sm:rounded-2xl">
        <h2 className="mb-2 text-lg font-semibold text-gray-900">Import from CSV</h2>
        <p className="mb-3 text-xs text-gray-500">
          Upload the club’s booking table. Each row becomes an event at the club’s exact tee time, confirmed with the course.
          Existing bookings within 7 minutes move onto it, without notifying anyone. Rows already on the calendar are skipped,
          so you can upload the whole table again after adding bookings.
        </p>

        <div className="space-y-3">
          <label className="block">
            <span className={labelText}>Venue</span>
            <select className={field} value={venue} onChange={e => { setVenue(e.target.value); setPreview(null) }}>
              {venues.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
            </select>
          </label>
          <label className="block">
            <span className={labelText}>CSV file</span>
            <input
              type="file"
              accept=".csv,text/csv"
              className="mt-1 block w-full text-sm"
              onChange={async e => {
                const file = e.target.files?.[0]
                setPreview(null)
                setCsv(file ? await file.text() : '')
              }}
            />
          </label>

          {preview && (
            <div className="space-y-3 rounded-xl border border-gray-200 p-3 text-sm">
              <p className="font-medium text-gray-800">
                {plural(toCreate, 'new event')} at {preview.venue}; {plural(movedPlayers, 'booked player')} moved onto events.
              </p>
              {venueMismatch && (
                <p className="text-amber-700">The file says “{preview.file_venues.join(', ')}”. Check you picked the right venue.</p>
              )}
              {preview.past_skipped > 0 && <p className="text-gray-500">{plural(preview.past_skipped, 'row')} before today skipped.</p>}
              {preview.unreadable.length > 0 && (
                <div className="text-red-700">
                  Couldn’t read {plural(preview.unreadable.length, 'row')}:
                  <ul className="ml-4 list-disc">
                    {preview.unreadable.slice(0, 5).map(u => <li key={u.line}>line {u.line}: {u.text}</li>)}
                  </ul>
                </div>
              )}
              {preview.unmatched.length > 0 && (
                <div className="text-amber-800">
                  {plural(preview.unmatched.length, 'booked tee time')} with no club tee time within 7 minutes will stay as they are:
                  <ul className="ml-4 list-disc">
                    {preview.unmatched.map(u => (
                      <li key={`${u.date}${u.tee_time}`}>{fmtDate(u.date)} {formatTeeTime(u.tee_time)}, {plural(u.players, 'player')}</li>
                    ))}
                  </ul>
                </div>
              )}
              {preview.overflows.length > 0 && (
                <div className="text-amber-800">
                  More players than slots, so a foursome will be added:
                  <ul className="ml-4 list-disc">
                    {preview.overflows.map(o => (
                      <li key={`${o.date}${o.tee_time}`}>{fmtDate(o.date)} {formatTeeTime(o.tee_time)}: {o.players} players, {o.slots} slots</li>
                    ))}
                  </ul>
                </div>
              )}
              <div className="max-h-72 overflow-y-auto rounded-lg border border-gray-100">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-gray-50 text-gray-500">
                    <tr>
                      <th className="px-2 py-1.5">Date</th>
                      <th className="px-2 py-1.5">Tee time</th>
                      <th className="px-2 py-1.5">Foursomes</th>
                      <th className="px-2 py-1.5">Bookings moved</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.events.map(e => (
                      <tr key={`${e.date}${e.tee_time}`} className={e.already_on_calendar ? 'text-gray-400' : 'text-gray-700'}>
                        <td className="px-2 py-1">{fmtDate(e.date)}</td>
                        <td className="px-2 py-1">{formatTeeTime(e.tee_time)}{e.already_on_calendar ? ' (already there)' : ''}</td>
                        <td className="px-2 py-1">{e.foursomes}</td>
                        <td className="px-2 py-1">
                          {e.moved.length === 0
                            ? '—'
                            : e.moved.map(m => `${formatTeeTime(m.from)} → ${formatTeeTime(e.tee_time)}, ${plural(m.players, 'player')}`).join('; ')}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          <div className="flex justify-end gap-2 pt-1">
            <AdminButton label="Close" variant="ghost" onClick={onClose} />
            {preview ? (
              <AdminButton
                label={busy ? 'Creating…' : `Create ${plural(toCreate, 'event')}`}
                disabled={busy || (toCreate === 0 && movedPlayers === 0)}
                onClick={() => void send(true)}
              />
            ) : (
              <AdminButton label={busy ? 'Reading…' : 'Preview'} disabled={busy || !csv || !venue} onClick={() => void send(false)} />
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
