'use client'

// Admin → Hosts → Events & Credits: hosts' photos of calendar events. Pay the
// credit or turn the photo down with a reason. API: /api/admin/event-photos.

import { useCallback, useEffect, useState } from 'react'
import { AdminButton, AdminCard } from '@/components/admin/AdminUI'
import { fmtDate } from '@/components/calendar/ManageEvents'
import { formatTeeTime } from '@/lib/utils'

interface Photo {
  id: string
  host_name: string
  venue_name: string
  event_date: string
  tee_time: string | null
  image_url: string
  status: 'pending' | 'approved' | 'declined'
  decline_reason: string | null
  paid: number | null
  players: string[]
}

export default function EventPhotosAdmin({ onToast }: { onToast: (msg: string, ok?: boolean) => void }) {
  const [photos, setPhotos] = useState<Photo[] | null>(null)
  const [amount, setAmount] = useState(0)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/admin/event-photos').catch(() => null)
    const json = await res?.json().catch(() => null)
    if (!res?.ok) return setError(json?.error ?? 'Could not load the photos.')
    setError(null)
    setAmount(json.amount)
    setPhotos(json.photos)
  }, [])
  useEffect(() => { void load() }, [load])

  const waiting = photos?.filter(p => p.status === 'pending') ?? []
  const answered = photos?.filter(p => p.status !== 'pending') ?? []

  return (
    <div className="mb-6">
      <AdminCard title="Calendar events: photos to approve">
        {error ? (
          <p className="text-sm text-red-700">{error} <button type="button" className="underline" onClick={() => void load()}>Try again</button></p>
        ) : photos === null ? (
          <p className="text-sm text-gray-400">Loading…</p>
        ) : (
          <>
            {waiting.length === 0 && <p className="text-sm text-gray-500">No photos waiting.</p>}
            <ul className="space-y-4">
              {waiting.map(p => <WaitingPhoto key={`${p.id} ${p.image_url}`} photo={p} defaultAmount={amount} onToast={onToast} onDone={() => void load()} />)}
            </ul>
            {answered.length > 0 && (
              <details className="mt-4">
                <summary className="cursor-pointer text-sm font-medium text-gray-600">Last answered ({answered.length})</summary>
                <ul className="mt-2 space-y-1 text-sm text-gray-600">
                  {answered.map(p => (
                    <li key={p.id}>
                      <a href={p.image_url} target="_blank" rel="noopener noreferrer" className="underline">{fmtDate(p.event_date)}</a>
                      {' '}{p.venue_name}, {p.host_name}: {p.status === 'approved' ? `$${p.paid ?? ''} paid` : `turned down (${p.decline_reason})`}
                    </li>
                  ))}
                </ul>
              </details>
            )}
          </>
        )}
      </AdminCard>
    </div>
  )
}

function WaitingPhoto({ photo: p, defaultAmount, onToast, onDone }: {
  photo: Photo
  defaultAmount: number
  onToast: (msg: string, ok?: boolean) => void
  onDone: () => void
}) {
  const [amount, setAmount] = useState(String(defaultAmount))
  const [note, setNote] = useState('')
  const [reason, setReason] = useState('')
  const [declining, setDeclining] = useState(false)
  const [busy, setBusy] = useState(false)

  async function answer(body: Record<string, unknown>, done: string) {
    setBusy(true)
    const res = await fetch(`/api/admin/event-photos/${p.id}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ image_url: p.image_url, ...body }),
    }).catch(() => null)
    const json = await res?.json().catch(() => null)
    setBusy(false)
    if (res?.ok) onToast(done)
    else onToast(json?.error ?? 'That didn’t work.', false)
    onDone()
  }

  return (
    <li className="flex flex-wrap gap-4 rounded-xl border border-gray-200 p-3">
      <a href={p.image_url} target="_blank" rel="noopener noreferrer">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img src={p.image_url} alt={`Group photo from ${p.host_name}`} className="h-28 w-28 rounded-lg border border-gray-200 object-cover" />
      </a>
      <div className="min-w-[14rem] flex-1 space-y-2">
        <div>
          <p className="text-sm font-semibold text-gray-900">{p.host_name}, {p.venue_name}</p>
          <p className="text-xs text-gray-500">{fmtDate(p.event_date)}{p.tee_time ? `, ${formatTeeTime(p.tee_time)}` : ''}</p>
          <p className="text-xs text-gray-600">Signed up: {p.players.join(', ') || 'nobody now'}</p>
        </div>
        {declining ? (
          <>
            <label className="block text-xs font-medium text-gray-600">
              Why? The host sees this.
              <input className="input mt-1 text-sm" value={reason} maxLength={500} onChange={e => setReason(e.target.value)} />
            </label>
            <div className="flex gap-2">
              <AdminButton label="Back" size="sm" variant="ghost" onClick={() => setDeclining(false)} />
              <AdminButton label="Turn down" size="sm" variant="danger" disabled={busy || !reason.trim()} onClick={() => void answer({ action: 'decline', reason }, `Turned down, and ${p.host_name} told why.`)} />
            </div>
          </>
        ) : (
          <>
            <div className="flex flex-wrap items-end gap-2">
              <label className="block text-xs font-medium text-gray-600">
                Credit ($)
                <input type="number" min={1} className="input mt-1 w-28 text-sm" value={amount} onChange={e => setAmount(e.target.value)} />
              </label>
              <AdminButton label={busy ? 'Saving…' : 'Pay credit'} size="sm" disabled={busy || !(Number(amount) > 0)} onClick={() => void answer({ action: 'approve', amount: Number(amount), note }, `$${amount} credited to ${p.host_name}.`)} />
              <AdminButton label="Turn down" size="sm" variant="ghost" disabled={busy} onClick={() => setDeclining(true)} />
            </div>
            {Number(amount) !== defaultAmount && (
              <input className="input text-sm" placeholder="Why the different amount? (optional, kept on the record)" value={note} maxLength={300} onChange={e => setNote(e.target.value)} />
            )}
          </>
        )}
      </div>
    </li>
  )
}
