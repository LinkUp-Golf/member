'use client'

// Host → My Events: the photo that earns the credit for an event they hosted.
// Send, replace, take back; says when one was paid or turned down and why.
// Nothing is drawn when no event needs one. API: /api/host/event-photos.

import { useCallback, useEffect, useRef, useState } from 'react'
import { AdminCard } from '@/components/admin/AdminUI'
import { fmtDate } from '@/components/calendar/ManageEvents'
import { formatTeeTime } from '@/lib/utils'
import { HOST_EVENT_GUEST_RATE_USD } from '@/lib/constants'

interface Photo {
  event_id: string
  venue_name: string
  event_date: string
  tee_time: string
  state: 'open' | 'pending' | 'declined' | 'approved'
  image_url: string | null
  decline_reason: string | null
}

const NOTE: Record<Photo['state'], string> = {
  open: 'Send a photo of the group',
  pending: 'Sent. We’re looking at it.',
  declined: 'Not accepted',
  approved: 'Credit paid',
}

export default function EventPhotos({ onToast }: { onToast: (msg: string, ok?: boolean) => void }) {
  const [photos, setPhotos] = useState<Photo[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const target = useRef<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch('/api/host/event-photos').catch(() => null)
    const json = await res?.json().catch(() => null)
    if (res?.ok) setPhotos(json?.photos ?? [])
  }, [])
  useEffect(() => { void load() }, [load])

  async function send(file: File) {
    const id = target.current
    if (!id) return
    if (!/^image\/(jpeg|png|webp)$/.test(file.type)) return onToast('Use a JPG, PNG, or WebP image.', false)
    if (file.size > 10 * 1024 * 1024) return onToast('Image must be under 10 MB.', false)
    setBusy(id)
    const data = new FormData()
    data.append('file', file)
    const res = await fetch(`/api/host/event-photos/${id}`, { method: 'POST', body: data }).catch(() => null)
    const json = await res?.json().catch(() => null)
    setBusy(null)
    if (res?.ok) onToast(json?.replaced ? 'Photo replaced.' : 'Photo sent.')
    else onToast(json?.error ?? 'Upload failed. Try again.', false)
    void load()
  }

  async function remove(id: string) {
    if (!window.confirm('Remove this photo? No credit is paid without one.')) return
    setBusy(id)
    const res = await fetch(`/api/host/event-photos/${id}`, { method: 'DELETE' }).catch(() => null)
    const json = await res?.json().catch(() => null)
    setBusy(null)
    if (res?.ok) onToast('Photo removed.')
    else onToast(json?.error ?? 'Could not remove the photo.', false)
    void load()
  }

  if (photos.length === 0) return null
  return (
    <div className="mb-6">
      <AdminCard title="Photos for credit">
        <p className="mb-3 text-sm text-gray-600">
          Send a photo of the group after each event. Once we approve it, ${HOST_EVENT_GUEST_RATE_USD} is added to your credits, one per day at a venue.
        </p>
        <input
          ref={input}
          type="file"
          accept="image/jpeg,image/png,image/webp"
          className="hidden"
          aria-label="Photo of the group"
          onChange={e => {
            const f = e.target.files?.[0]
            if (f) void send(f)
            e.target.value = ''
          }}
        />
        <ul className="divide-y divide-gray-100">
          {photos.map(p => (
            <li key={p.event_id} className="flex flex-wrap items-center gap-3 py-3">
              {p.image_url && (
                <a href={p.image_url} target="_blank" rel="noopener noreferrer" aria-label={`Your photo from ${fmtDate(p.event_date)}`}>
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={p.image_url} alt="" className="h-12 w-12 rounded-lg border border-gray-200 object-cover" />
                </a>
              )}
              <div className="min-w-[10rem] flex-1">
                <p className="text-sm font-medium text-gray-900">{p.venue_name}</p>
                <p className="text-xs text-gray-500">{fmtDate(p.event_date)}, {formatTeeTime(p.tee_time)}</p>
                <p className={`text-xs ${p.state === 'declined' ? 'text-red-700' : p.state === 'approved' ? 'text-green-800' : 'text-gray-600'}`}>
                  {NOTE[p.state]}{p.decline_reason ? `: ${p.decline_reason}` : ''}
                </p>
              </div>
              {p.state !== 'approved' && (
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    disabled={busy !== null}
                    className={`btn btn-sm ${p.state === 'pending' ? 'btn-outline' : 'btn-gold'}`}
                    onClick={() => { target.current = p.event_id; input.current?.click() }}
                  >
                    {busy === p.event_id ? 'Sending…' : p.state === 'open' ? 'Send photo' : p.state === 'pending' ? 'Replace' : 'Send another'}
                  </button>
                  {p.state === 'pending' && (
                    <button type="button" disabled={busy !== null} className="text-xs font-medium text-gray-500 hover:text-red-700" onClick={() => void remove(p.event_id)}>
                      Remove
                    </button>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      </AdminCard>
    </div>
  )
}
