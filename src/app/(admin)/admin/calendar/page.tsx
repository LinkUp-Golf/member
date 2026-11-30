'use client'

// Admin → Calendar: the community calendar's events. Add one event or a
// repeating series, edit, confirm with the course (grey → blue, with the
// actual tee time), and cancel. Release 2 of the community calendar.
//
// Admins today. The API (src/app/api/calendar/manage) already applies the
// Captain and Host rules, so the same screen opens to them once the admin
// module lets Captains in.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { AdminPageHeader, AdminButton } from '@/components/admin/AdminUI'
import { formatTeeTime } from '@/lib/utils'
import { parseClock } from '@/lib/events/import'
import CalendarImportDialog from '@/components/admin/CalendarImportDialog'
import CalendarLiveSwitch from '@/components/admin/CalendarLiveSwitch'
import CalendarCopyDialog from '@/components/admin/CalendarCopyDialog'
import { CalendarHostsDialog, CalendarOldBookingsDialog } from '@/components/admin/CalendarCheckDialogs'
import EventPlayersPanel from '@/components/admin/EventPlayersPanel'

interface ManagedEvent {
  id: string
  course_id: string
  venue_name: string
  event_date: string
  tee_time: string
  actual_tee_time: string | null
  foursomes: number
  price: number | null
  host_member_id: string | null
  host_name: string | null
  confirmed_with_course: boolean
  status: 'scheduled' | 'cancelled' | 'completed'
  notes: string | null
  slots_total: number
  slots_taken: number
  waitlisted: number
  to_confirm: number
  players: { name: string; guests: string[]; waitlisted: boolean; tentative: boolean }[]
}
interface Venue { id: string; name: string; max_players_per_day: number }
interface Person { id: string; name: string }

const WEEKDAYS = [
  { n: 1, label: 'Mon' }, { n: 2, label: 'Tue' }, { n: 3, label: 'Wed' }, { n: 4, label: 'Thu' },
  { n: 5, label: 'Fri' }, { n: 6, label: 'Sat' }, { n: 7, label: 'Sun' },
]

const field = 'mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-sm text-gray-800 focus:border-green-600 focus:outline-none'
const labelText = 'text-sm font-medium text-gray-700'

function fmtDate(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}
const hhmm = (t: string | null) => (t ? t.slice(0, 5) : '')

/** "12:08 PM" for a stored 'HH:MM:SS', '' for none. */
const showTime = (t: string | null) => (t ? formatTeeTime(t).toUpperCase() : '')

/**
 * A tee time typed as text — "12:08 PM", "1:30pm", "13:30" — instead of the
 * browser's time dial, which Greg found a pain and which silently dropped a
 * half-typed time. Read with parseClock; tidied to "12:08 PM" on leaving.
 */
function TimeInput({ id, value, onChange, placeholder = "e.g. 12:08 PM" }: { id?: string; value: string; onChange: (v: string) => void; placeholder?: string }) {
  const parsed = value.trim() ? parseClock(value) : null
  const bad = value.trim() !== '' && !parsed
  return (
    <>
      <input
        id={id}
        type="text"
        inputMode="text"
        autoComplete="off"
        className={field}
        value={value}
        placeholder={placeholder}
        onChange={e => onChange(e.target.value)}
        onBlur={() => { if (parsed) onChange(showTime(parsed)) }}
      />
      {bad && <span className="mt-1 block text-xs text-red-600">Type a time like 12:08 PM or 13:30</span>}
    </>
  )
}

export default function AdminCalendarPage() {
  const today = new Date().toISOString().slice(0, 10)
  const [from, setFrom] = useState(today)
  const [venueFilter, setVenueFilter] = useState('')
  const [showCancelled, setShowCancelled] = useState(false)
  const [newestFirst, setNewestFirst] = useState(false)
  const [events, setEvents] = useState<ManagedEvent[]>([])
  const [venues, setVenues] = useState<Venue[]>([])
  const [hostOptions, setHostOptions] = useState<Record<string, Person[]>>({})
  const [defaultHosts, setDefaultHosts] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null)
  const [editing, setEditing] = useState<ManagedEvent | 'new' | null>(null)
  const [seriesOpen, setSeriesOpen] = useState(false)
  const [importOpen, setImportOpen] = useState(false)
  const [copyOpen, setCopyOpen] = useState(false)
  const [check, setCheck] = useState<'hosts' | 'old' | null>(null)

  const notify = (msg: string, ok = true) => {
    setToast({ msg, ok })
    setTimeout(() => setToast(null), 4000)
  }

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const to = new Date(Date.parse(`${from}T00:00:00Z`) + 120 * 864e5).toISOString().slice(0, 10)
      const res = await fetch(`/api/calendar/manage?from=${from}&to=${to}`)
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Could not load the calendar')
      setEvents(json.events)
      setVenues(json.venues)
      setHostOptions(json.hostOptions)
      setDefaultHosts(json.defaultHosts ?? {})
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the calendar')
    } finally {
      setLoading(false)
    }
  }, [from])

  useEffect(() => { void load() }, [load])

  const shown = useMemo(
    () => events.filter(e => (!venueFilter || e.course_id === venueFilter) && (showCancelled || e.status !== 'cancelled')),
    [events, venueFilter, showCancelled],
  )
  const byDate = useMemo(() => {
    const map = new Map<string, ManagedEvent[]>()
    shown.forEach(e => map.set(e.event_date, [...(map.get(e.event_date) ?? []), e]))
    const days = [...map.entries()]
    // Latest first reverses both the days and the tee times within each.
    return newestFirst ? days.reverse().map(([d, list]) => [d, [...list].reverse()] as [string, ManagedEvent[]]) : days
  }, [shown, newestFirst])

  async function cancelEvent(e: ManagedEvent) {
    const who = e.slots_taken - (e.host_member_id ? 1 : 0) + e.waitlisted
    const warn = who > 0 ? `\n\n${who} member${who === 1 ? ' is' : 's are'} signed up. They'll each get an email and a push saying it's cancelled.` : ''
    if (!window.confirm(`Cancel the ${hhmm(e.actual_tee_time ?? e.tee_time)} event at ${e.venue_name} on ${fmtDate(e.event_date)}?${warn}`)) return
    const res = await fetch(`/api/calendar/manage/${e.id}`, { method: 'DELETE' })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) return notify(json.error ?? 'Could not cancel', false)
    notify('Event cancelled')
    void load()
  }

  return (
    <div className="p-4 sm:p-8">
      <AdminPageHeader title="Calendar" description="Events members join. Grey is tentative; blue is confirmed with the course." />

      {toast && (
        <div className={`fixed top-6 right-6 z-50 max-w-sm px-4 py-3 rounded-xl shadow-lg text-sm font-medium ${toast.ok ? 'bg-green-900 text-white' : 'bg-red-600 text-white'}`}>
          {toast.msg}
        </div>
      )}

      <CalendarLiveSwitch onError={msg => notify(msg, false)} />

      <div className="mb-5 flex flex-wrap items-end gap-3">
        <label className="block">
          <span className={labelText}>From</span>
          <input type="date" className={field} value={from} onChange={e => setFrom(e.target.value || today)} />
        </label>
        <label className="block min-w-[12rem]">
          <span className={labelText}>Venue</span>
          <select className={field} value={venueFilter} onChange={e => setVenueFilter(e.target.value)}>
            <option value="">All venues</option>
            {venues.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </label>
        <label className="block">
          <span className={labelText}>Order</span>
          <select className={field} value={newestFirst ? 'desc' : 'asc'} onChange={e => setNewestFirst(e.target.value === 'desc')}>
            <option value="asc">Earliest first</option>
            <option value="desc">Latest first</option>
          </select>
        </label>
        <label className="flex items-center gap-2 pb-2.5 text-sm text-gray-600">
          <input type="checkbox" checked={showCancelled} onChange={e => setShowCancelled(e.target.checked)} />
          Show cancelled
        </label>
        <div className="ml-auto flex flex-wrap justify-end gap-2">
          {/* The members' calendar isn't in the member menu until the switch-over from Book. */}
          <a href="/calendar" target="_blank" rel="noreferrer" className="self-center px-2 text-sm font-medium text-green-800 underline">
            Members’ view
          </a>
          <AdminButton label="Aviara hosts" variant="ghost" onClick={() => setCheck('hosts')} disabled={venues.length === 0} />
          <AdminButton label="Check old bookings" variant="ghost" onClick={() => setCheck('old')} disabled={venues.length === 0} />
          <AdminButton label="Copy other rounds" variant="ghost" onClick={() => setCopyOpen(true)} disabled={venues.length === 0} />
          <AdminButton label="Import CSV" variant="ghost" onClick={() => setImportOpen(true)} disabled={venues.length === 0} />
          <AdminButton label="Repeating series" variant="ghost" onClick={() => setSeriesOpen(true)} disabled={venues.length === 0} />
          <AdminButton label="+ New event" onClick={() => setEditing('new')} disabled={venues.length === 0} />
        </div>
      </div>

      {loading ? (
        <p className="text-sm text-gray-400">Loading…</p>
      ) : error ? (
        <div className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error} <button type="button" className="underline" onClick={() => void load()}>Try again</button>
        </div>
      ) : byDate.length === 0 ? (
        <p className="text-sm text-gray-500">No events in the next 120 days{venueFilter ? ' at this venue' : ''}.</p>
      ) : (
        <div className="space-y-5">
          {byDate.map(([date, list]) => (
            <section key={date}>
              <h2 className="mb-2 text-sm font-semibold text-gray-500">{fmtDate(date)}</h2>
              <div className="space-y-2">
                {list.map(e => <EventRowCard key={e.id} event={e} onEdit={() => setEditing(e)} onCancel={() => void cancelEvent(e)} />)}
              </div>
            </section>
          ))}
        </div>
      )}

      {editing && (
        <EventDialog
          event={editing === 'new' ? null : editing}
          venues={venues}
          hostOptions={hostOptions}
          defaultHosts={defaultHosts}
          onPlayersChanged={() => void load()}
          onClose={() => setEditing(null)}
          onSaved={msg => { setEditing(null); notify(msg); void load() }}
          onError={msg => notify(msg, false)}
        />
      )}
      {check && (() => {
        const Dialog = check === 'hosts' ? CalendarHostsDialog : CalendarOldBookingsDialog
        return (
          <Dialog
            onClose={() => setCheck(null)}
            onSaved={msg => { setCheck(null); notify(msg); void load() }}
            onError={msg => { notify(msg, false); void load() }}
          />
        )
      })()}
      {copyOpen && (
        <CalendarCopyDialog
          onClose={() => setCopyOpen(false)}
          onSaved={msg => { setCopyOpen(false); notify(msg); void load() }}
          onError={msg => notify(msg, false)}
        />
      )}
      {importOpen && (
        <CalendarImportDialog
          venues={venues}
          onClose={() => setImportOpen(false)}
          onSaved={msg => { setImportOpen(false); notify(msg); void load() }}
          onError={msg => notify(msg, false)}
        />
      )}
      {seriesOpen && (
        <SeriesDialog
          venues={venues}
          hostOptions={hostOptions}
          defaultHosts={defaultHosts}
          onClose={() => setSeriesOpen(false)}
          onSaved={msg => { setSeriesOpen(false); notify(msg); void load() }}
          onError={msg => notify(msg, false)}
        />
      )}
    </div>
  )
}

function EventRowCard({ event: e, onEdit, onCancel }: { event: ManagedEvent; onEdit: () => void; onCancel: () => void }) {
  const confirmed = e.confirmed_with_course
  const cancelled = e.status === 'cancelled'
  const tone = cancelled
    ? 'border-gray-200 bg-gray-50 opacity-60'
    : confirmed ? 'border-blue-200 bg-blue-50' : 'border-gray-200 bg-gray-100'
  const shifted = e.actual_tee_time && e.actual_tee_time !== e.tee_time
  return (
    <div className={`flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border px-4 py-3 ${tone}`}>
      <div className="min-w-[5.5rem]">
        <p className="text-base font-semibold text-gray-900">{formatTeeTime(e.actual_tee_time ?? e.tee_time)}</p>
        {shifted && <p className="text-[11px] text-gray-500">posted {formatTeeTime(e.tee_time)}</p>}
      </div>
      <div className="min-w-[10rem] flex-1">
        <p className="text-sm font-medium text-gray-800">{e.venue_name}</p>
        <p className="text-xs text-gray-500">
          {e.foursomes} foursome{e.foursomes === 1 ? '' : 's'} · Host: {e.host_name ?? 'none'}
          {e.price !== null && ` · $${Number(e.price).toFixed(2).replace(/\.00$/, '')}`}
        </p>
      </div>
      <div className="text-sm text-gray-700">
        {e.slots_taken}/{e.slots_total} slots
        {e.waitlisted > 0 && <span className="ml-1 text-xs text-amber-700">· {e.waitlisted} waiting</span>}
        {e.to_confirm > 0 && (
          <span className="ml-2 rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-800">
            {e.to_confirm} late booking{e.to_confirm === 1 ? '' : 's'} to confirm
          </span>
        )}
      </div>
      <span className={`rounded-full px-2.5 py-0.5 text-xs font-medium ${cancelled ? 'bg-gray-200 text-gray-600' : confirmed ? 'bg-blue-600 text-white' : 'bg-gray-300 text-gray-700'}`}>
        {cancelled ? 'Cancelled' : confirmed ? 'Confirmed' : 'Tentative'}
      </span>
      {!cancelled && (
        <div className="flex gap-2">
          <AdminButton label="Edit" size="sm" variant="ghost" onClick={onEdit} />
          <AdminButton label="Cancel" size="sm" variant="danger" onClick={onCancel} />
        </div>
      )}
      {!cancelled && (e.host_name || e.players.length > 0) && (
        <ul className="flex basis-full flex-wrap gap-1.5 text-xs" aria-label="Players">
          {e.host_name && <li className="rounded-full border border-green-200 bg-white px-2.5 py-1 font-medium text-green-900">{e.host_name} (host)</li>}
          {[...e.players].sort((a, b) => Number(a.waitlisted) - Number(b.waitlisted)).flatMap((p, i) => [
            <li key={i} className={`rounded-full border px-2.5 py-1 ${p.waitlisted ? 'border-dashed border-gray-300 text-gray-500' : 'border-gray-200 bg-white text-gray-800'}`}>
              {p.name}
              {p.waitlisted && ' (waitlist)'}
              {p.tentative && ' (to confirm)'}
            </li>,
            ...(p.waitlisted ? [] : p.guests.map((g, n) => (
              <li key={`${i}-${n}`} className="rounded-full border border-gray-200 bg-white px-2.5 py-1 text-gray-800">{g} (guest of {p.name})</li>
            ))),
          ])}
        </ul>
      )}
    </div>
  )
}

function Modal({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center sm:items-center">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/30" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-label={title} className="relative max-h-[92vh] w-full max-w-lg overflow-y-auto rounded-t-2xl bg-white p-5 sm:rounded-2xl">
        <div className="mb-4 flex items-center justify-between">
          <h2 className="text-lg font-semibold text-gray-900">{title}</h2>
          <button type="button" onClick={onClose} className="text-gray-400 hover:text-gray-600" aria-label="Close">✕</button>
        </div>
        {children}
      </div>
    </div>
  )
}

function HostSelect({ venueId, hostOptions, value, onChange }: {
  venueId: string; hostOptions: Record<string, Person[]>; value: string; onChange: (v: string) => void
}) {
  const options = hostOptions[venueId] ?? []
  return (
    <label className="block">
      <span className={labelText}>Host (takes the first slot)</span>
      <select className={field} value={value} onChange={e => onChange(e.target.value)}>
        <option value="">No host (public course)</option>
        {options.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
        {value && !options.some(p => p.id === value) && <option value={value}>Current host</option>}
      </select>
    </label>
  )
}

function EventDialog({ event, venues, hostOptions, defaultHosts, onPlayersChanged, onClose, onSaved, onError }: {
  event: ManagedEvent | null
  onPlayersChanged: () => void
  venues: Venue[]
  hostOptions: Record<string, Person[]>
  defaultHosts: Record<string, string>
  onClose: () => void
  onSaved: (msg: string) => void
  onError: (msg: string) => void
}) {
  const [venue, setVenue] = useState(event?.course_id ?? venues[0]?.id ?? '')
  const [date, setDate] = useState(event?.event_date ?? '')
  const [tee, setTee] = useState(showTime(event?.tee_time ?? null))
  const [actual, setActual] = useState(showTime(event?.actual_tee_time ?? null))
  const teeTime = parseClock(tee)
  const actualTime = actual.trim() ? parseClock(actual) : null
  const [foursomes, setFoursomes] = useState(String(event?.foursomes ?? 1))
  const [price, setPrice] = useState(event?.price === null || event?.price === undefined ? '' : String(event.price))
  const [host, setHost] = useState(event ? event.host_member_id ?? '' : defaultHosts[venue] ?? '')
  const [notes, setNotes] = useState(event?.notes ?? '')
  const [confirmed, setConfirmed] = useState(event?.confirmed_with_course ?? false)
  const [saving, setSaving] = useState(false)

  const shift = actualTime && teeTime ? Math.abs((Number(actualTime.slice(0, 2)) * 60 + Number(actualTime.slice(3, 5))) - (Number(teeTime.slice(0, 2)) * 60 + Number(teeTime.slice(3, 5)))) : 0

  async function save() {
    setSaving(true)
    const body: Record<string, unknown> = {
      course_id: venue, event_date: date, tee_time: teeTime, foursomes: Number(foursomes), price, host_member_id: host, notes,
    }
    Object.assign(body, { actual_tee_time: actualTime ?? '', confirmed_with_course: confirmed })
    const res = await fetch(event ? `/api/calendar/manage/${event.id}` : '/api/calendar/manage', {
      method: event ? 'PATCH' : 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(event ? body : { kind: 'single', ...body }),
    })
    const json = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) return onError(json.error ?? 'Could not save')
    if (!event) return onSaved('Event added')
    const changed = (json.changes ?? []).length
    const signed = json.signed_up ?? 0
    onSaved(
      changed && signed
        ? `Saved. ${signed} signed-up member${signed === 1 ? '' : 's'} have been told what changed and may cancel free.`
        : 'Saved',
    )
  }

  return (
    <Modal title={event ? 'Edit event' : 'New event'} onClose={onClose}>
      <div className="space-y-3">
        <label className="block">
          <span className={labelText}>Venue</span>
          <select className={field} value={venue} onChange={e => { setVenue(e.target.value); if (!event) setHost(defaultHosts[e.target.value] ?? '') }}>
            {venues.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className={labelText}>Date</span>
            <input type="date" className={field} value={date} onChange={e => setDate(e.target.value)} /></label>
          <div className="block"><label htmlFor="event-tee-time" className={labelText}>Posted tee time</label>
            <TimeInput id="event-tee-time" value={tee} onChange={setTee} /></div>
          <label className="block"><span className={labelText}>Foursomes</span>
            <input type="number" min={1} max={20} className={field} value={foursomes} onChange={e => setFoursomes(e.target.value)} /></label>
          <label className="block"><span className={labelText}>Price per member ($)</span>
            <input type="number" min={0} step="0.01" className={field} value={price} onChange={e => setPrice(e.target.value)} placeholder="Paid at the club" /></label>
        </div>
        <HostSelect venueId={venue} hostOptions={hostOptions} value={host} onChange={setHost} />

        {/* On the new-event form too: an event can be posted already confirmed (Greg). */}
        <div className="rounded-xl border border-blue-100 bg-blue-50/50 p-3">
          <label className="flex items-center gap-2 text-sm font-medium text-gray-800">
            <input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
            Confirmed with course
          </label>
          <div className="mt-2 block"><label htmlFor="event-actual-tee-time" className={labelText}>Actual tee time</label>
            <TimeInput id="event-actual-tee-time" value={actual} onChange={setActual} placeholder="Same as posted" /></div>
          {shift > 30 && (
            <p className="mt-1 text-xs text-amber-700">That’s {shift} minutes from the posted time. Members can cancel free if it doesn’t work for them.</p>
          )}
        </div>

        {event && <EventPlayersPanel eventId={event.id} onError={onError} onChanged={onPlayersChanged} />}

        <label className="block"><span className={labelText}>Notes</span>
          <textarea rows={2} className={field} value={notes} onChange={e => setNotes(e.target.value)} /></label>

        <div className="flex justify-end gap-2 pt-1">
          <AdminButton label="Close" variant="ghost" onClick={onClose} />
          <AdminButton label={saving ? 'Saving…' : event ? 'Save' : 'Add event'} disabled={saving || !venue || !date || !teeTime || (actual.trim() !== '' && !actualTime)} onClick={() => void save()} />
        </div>
      </div>
    </Modal>
  )
}

function SeriesDialog({ venues, hostOptions, defaultHosts, onClose, onSaved, onError }: {
  venues: Venue[]
  hostOptions: Record<string, Person[]>
  defaultHosts: Record<string, string>
  onClose: () => void
  onSaved: (msg: string) => void
  onError: (msg: string) => void
}) {
  const [venue, setVenue] = useState(venues[0]?.id ?? '')
  const [start, setStart] = useState('')
  const [end, setEnd] = useState('')
  const [days, setDays] = useState<number[]>([1, 2, 3, 4, 5, 6, 7])
  const [tee, setTee] = useState('')
  const teeTime = parseClock(tee)
  const [foursomes, setFoursomes] = useState('1')
  const [price, setPrice] = useState('')
  const [host, setHost] = useState(defaultHosts[venues[0]?.id ?? ''] ?? '')
  const [confirmedUntil, setConfirmedUntil] = useState('')
  const [saving, setSaving] = useState(false)

  const count = useMemo(() => {
    if (!start || !end || end < start) return 0
    let n = 0
    for (let d = new Date(`${start}T00:00:00Z`); d <= new Date(`${end}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + 1)) {
      const wd = d.getUTCDay() === 0 ? 7 : d.getUTCDay()
      if (days.includes(wd)) n++
      if (n > 800) break
    }
    return n
  }, [start, end, days])

  async function save() {
    if (!window.confirm(`Create up to ${count} events? Dates that already have this event are skipped.`)) return
    setSaving(true)
    const res = await fetch('/api/calendar/manage', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'series', course_id: venue, start_date: start, end_date: end, weekdays: days,
        tee_time: teeTime, foursomes: Number(foursomes), price, host_member_id: host, confirmed_until: confirmedUntil,
      }),
    })
    const json = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) return onError(json.error ?? 'Could not create the series')
    const made = (json.created ?? []).length
    const skipped = (json.skipped?.already_posted ?? 0) + (json.skipped?.over_daily_cap?.length ?? 0)
    onSaved(`${made} event${made === 1 ? '' : 's'} added${skipped ? `, ${skipped} skipped` : ''}`)
  }

  return (
    <Modal title="Repeating series" onClose={onClose}>
      <div className="space-y-3">
        <p className="text-xs text-gray-500">Creates one event per date. Each can be edited or cancelled on its own afterwards.</p>
        <label className="block">
          <span className={labelText}>Venue</span>
          <select className={field} value={venue} onChange={e => { setVenue(e.target.value); setHost(defaultHosts[e.target.value] ?? '') }}>
            {venues.map(v => <option key={v.id} value={v.id}>{v.name}</option>)}
          </select>
        </label>
        <div className="grid grid-cols-2 gap-3">
          <label className="block"><span className={labelText}>From</span>
            <input type="date" className={field} value={start} onChange={e => setStart(e.target.value)} /></label>
          <label className="block"><span className={labelText}>To</span>
            <input type="date" className={field} value={end} onChange={e => setEnd(e.target.value)} /></label>
        </div>
        <div>
          <span className={labelText}>Days</span>
          <div className="mt-1 flex flex-wrap gap-1.5">
            {WEEKDAYS.map(w => (
              <button
                key={w.n}
                type="button"
                onClick={() => setDays(d => (d.includes(w.n) ? d.filter(x => x !== w.n) : [...d, w.n].sort()))}
                className={`rounded-lg px-2.5 py-1.5 text-xs font-medium ${days.includes(w.n) ? 'bg-green-900 text-white' : 'bg-gray-100 text-gray-600'}`}
              >
                {w.label}
              </button>
            ))}
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div className="block"><label htmlFor="series-tee-time" className={labelText}>Tee time</label>
            <TimeInput id="series-tee-time" value={tee} onChange={setTee} /></div>
          <label className="block"><span className={labelText}>Foursomes</span>
            <input type="number" min={1} max={20} className={field} value={foursomes} onChange={e => setFoursomes(e.target.value)} /></label>
          <label className="block"><span className={labelText}>Price per member ($)</span>
            <input type="number" min={0} step="0.01" className={field} value={price} onChange={e => setPrice(e.target.value)} /></label>
          <label className="block"><span className={labelText}>Confirmed through</span>
            <input type="date" className={field} value={confirmedUntil} onChange={e => setConfirmedUntil(e.target.value)} /></label>
        </div>
        <HostSelect venueId={venue} hostOptions={hostOptions} value={host} onChange={setHost} />
        <p className="text-sm text-gray-700">{count} date{count === 1 ? '' : 's'} in this range.</p>
        <div className="flex justify-end gap-2 pt-1">
          <AdminButton label="Close" variant="ghost" onClick={onClose} />
          <AdminButton label={saving ? 'Creating…' : 'Create events'} disabled={saving || !count || !teeTime || count > 731} onClick={() => void save()} />
        </div>
      </div>
    </Modal>
  )
}
