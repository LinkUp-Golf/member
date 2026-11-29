'use client'

// Admin → Calendar: the switch that makes the community calendar members'
// place to book (src/lib/calendar/live.ts). Asks before flipping either way.

import { useEffect, useState } from 'react'

export default function CalendarLiveSwitch({ onError }: { onError: (msg: string) => void }) {
  const [live, setLive] = useState<boolean | null>(null)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    fetch('/api/admin/calendar-live')
      .then(r => (r.ok ? r.json() : { live: null }))
      .then(d => setLive(typeof d.live === 'boolean' ? d.live : null))
      .catch(() => setLive(null))
  }, [])

  async function flip() {
    if (live === null) return
    const next = !live
    const question = next
      ? 'Make the calendar live for members?\n\nTheir Book tab will open the calendar, and new bookings through the old Book screens stop. Rounds already booked stay under My bookings.\n\nImport Aviara’s bookings first.'
      : 'Turn the calendar off for members?\n\nTheir Book tab goes back to the old tee-time booking.'
    if (!window.confirm(question)) return
    setSaving(true)
    const res = await fetch('/api/admin/calendar-live', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ live: next }),
    })
    const json = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) return onError(json.error ?? 'Could not change the switch')
    setLive(json.live)
  }

  if (live === null) return null

  return (
    <div className={`mb-5 flex flex-wrap items-center justify-between gap-3 rounded-xl border px-4 py-3 ${live ? 'border-green-200 bg-green-50' : 'border-amber-200 bg-amber-50'}`}>
      <div>
        <p className="text-sm font-semibold text-gray-900">
          {live ? 'The calendar is live for members' : 'The calendar is not live for members yet'}
        </p>
        <p className="text-xs text-gray-600">
          {live
            ? 'Members book through the calendar. The old Book screens only show rounds already booked.'
            : 'Members still book through the old Book screens. Admins can preview the calendar with Members’ view.'}
        </p>
      </div>
      <button
        type="button"
        disabled={saving}
        onClick={() => void flip()}
        className={`rounded-xl px-4 py-2 text-sm font-semibold ${live ? 'bg-white text-gray-700 border border-gray-200' : 'bg-green-900 text-white'} disabled:opacity-50`}
      >
        {saving ? 'Saving…' : live ? 'Turn off' : 'Make it live'}
      </button>
    </div>
  )
}
