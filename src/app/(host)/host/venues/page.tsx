'use client'

// Host → My Venues (Greg, 2026-12-14): the venues a host is approved at, each
// with its club rules — no phones in some areas, no hats in the clubhouse, no
// golf shoes in the parking lot. Typed as plain text, one rule a line; members
// see them on the calendar before they join. Any host at the venue may change
// them, and so may an admin (Admin → Courses).
// Rules: src/lib/venues/club-rules.ts; API: /api/host/venues.

import { useCallback, useEffect, useState } from 'react'
import { AdminPageHeader } from '@/components/admin/AdminUI'
import { ContentLoader } from '@/components/ui/Loading'
import { errorMessage } from '@/lib/errors/error-message'
import { CLUB_RULES_MAX_LENGTH } from '@/lib/venues/club-rules'

interface Venue {
  id: string
  name: string
  city: string | null
  club_rules: string | null
}

const PLACEHOLDER = 'No mobile phones in the clubhouse\nNo hats indoors\nChange into golf shoes in the locker room, not the parking lot\nCollared shirts; no denim'

export default function HostVenuesPage() {
  const [venues, setVenues] = useState<Venue[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch('/api/host/venues')
      const json = await res.json().catch(() => ({}))
      if (res.ok) setVenues(json.venues ?? [])
      else setError(errorMessage(json, 'Could not load your venues.'))
    } catch {
      setError('Could not load your venues.')
    }
  }, [])

  useEffect(() => { void load() }, [load])

  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-8">
      <AdminPageHeader
        title="My Venues"
        description="Every club has its own rules. Write down the ones members should know before they arrive, one per line. They’re shown on the calendar before anyone joins an event here."
      />

      {error && (
        <div role="alert" className="mb-4 rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error} <button type="button" className="underline" onClick={() => void load()}>Try again</button>
        </div>
      )}

      {venues === null ? (
        !error && <ContentLoader />
      ) : venues.length === 0 ? (
        <p className="rounded-xl border border-gray-100 bg-white px-5 py-10 text-center text-sm italic text-gray-400">
          You aren’t a host at any venue yet. An admin adds your venues.
        </p>
      ) : (
        <div className="space-y-4">
          {venues.map(v => (
            <VenueRules key={v.id} venue={v} onSaved={rules => setVenues(list => (list ?? []).map(x => (x.id === v.id ? { ...x, club_rules: rules } : x)))} />
          ))}
        </div>
      )}
    </div>
  )
}

function VenueRules({ venue, onSaved }: { venue: Venue; onSaved: (rules: string | null) => void }) {
  const [text, setText] = useState(venue.club_rules ?? '')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null)
  const changed = text.trim() !== (venue.club_rules ?? '').trim()
  const tooLong = text.length > CLUB_RULES_MAX_LENGTH

  const save = async () => {
    setSaving(true)
    setMessage(null)
    try {
      const res = await fetch('/api/host/venues', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ course_id: venue.id, club_rules: text }),
      })
      const json = await res.json().catch(() => ({}))
      if (res.ok) {
        onSaved(json.club_rules ?? null)
        setText(json.club_rules ?? '')
        setMessage({ ok: true, text: json.club_rules ? 'Saved. Members see these on the calendar.' : 'Cleared.' })
      } else {
        setMessage({ ok: false, text: errorMessage(json, 'Could not save.') })
      }
    } catch {
      setMessage({ ok: false, text: 'Could not save.' })
    } finally {
      setSaving(false)
    }
  }

  const id = `club-rules-${venue.id}`
  return (
    <section className="rounded-xl border border-gray-100 bg-white p-4 sm:p-5">
      <h2 className="text-base font-semibold text-gray-900">{venue.name}</h2>
      {venue.city && <p className="text-xs text-gray-500">{venue.city}</p>}

      <label htmlFor={id} className="mt-4 block text-sm font-medium text-gray-700">Club rules</label>
      <textarea
        id={id}
        value={text}
        onChange={e => { setText(e.target.value); setMessage(null) }}
        placeholder={PLACEHOLDER}
        rows={6}
        className="mt-1.5 w-full resize-y rounded-xl border border-gray-200 px-3 py-2 text-sm outline-none focus:border-green-700"
      />
      <div className="mt-1 flex items-center justify-between gap-3 text-xs">
        <span className={tooLong ? 'text-red-600' : 'text-gray-400'}>
          {text.length.toLocaleString('en-US')} / {CLUB_RULES_MAX_LENGTH.toLocaleString('en-US')}
        </span>
        {message && (
          <span role="status" className={message.ok ? 'text-green-700' : 'text-red-600'}>{message.text}</span>
        )}
      </div>
      <div className="mt-3 flex justify-end">
        <button
          type="button"
          disabled={!changed || saving || tooLong}
          onClick={() => void save()}
          className="rounded-xl bg-green-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </section>
  )
}
