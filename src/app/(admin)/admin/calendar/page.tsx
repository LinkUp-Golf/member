'use client'

// Admin → Calendar: the community calendar's events. Add one event or a
// repeating series, edit, confirm with the course (grey → blue, with the
// actual tee time), and cancel. Release 2 of the community calendar.
//
// Admins today; a Host has their own screen (/host/events).

import { useCallback, useEffect, useMemo, useState } from 'react'
import { AdminPageHeader, AdminButton } from '@/components/admin/AdminUI'
import { EventDialog, EventRowCard, SeriesDialog, field, fmtDate, hhmm, labelText, type ManagedEvent, type Person, type Venue } from '@/components/calendar/ManageEvents'
import CalendarImportDialog from '@/components/admin/CalendarImportDialog'
import CalendarLiveSwitch from '@/components/admin/CalendarLiveSwitch'
import CalendarCopyDialog from '@/components/admin/CalendarCopyDialog'
import { CalendarHostsDialog, CalendarOldBookingsDialog } from '@/components/admin/CalendarCheckDialogs'
import DayEmailDialog from '@/components/admin/DayEmailDialog'
import ShufflePlayersDialog from '@/components/admin/ShufflePlayersDialog'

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
  const [emailDay, setEmailDay] = useState<string | null>(null)
  const [shuffleDay, setShuffleDay] = useState<string | null>(null)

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
        <div className={`fixed top-6 right-6 z-[60] max-w-sm px-4 py-3 rounded-xl shadow-lg text-sm font-medium ${toast.ok ? 'bg-green-900 text-white' : 'bg-red-600 text-white'}`}>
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
              <div className="mb-2 flex items-center justify-between gap-3">
                <h2 className="text-sm font-semibold text-gray-500">{fmtDate(date)}</h2>
                {list.some(e => e.status !== 'cancelled') && (
                  <div className="flex flex-wrap justify-end gap-2">
                    <AdminButton label="Shuffle sheet players" size="sm" variant="ghost" onClick={() => setShuffleDay(date)} />
                    <AdminButton label="Email all players" size="sm" variant="ghost" onClick={() => setEmailDay(date)} />
                  </div>
                )}
              </div>
              <div className="space-y-2">
                {list.map(e => <EventRowCard key={e.id} event={e} onEdit={() => setEditing(e)} onCancel={() => void cancelEvent(e)} onAnswered={() => void load()} />)}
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
      {emailDay && (
        <DayEmailDialog
          date={emailDay}
          courseId={venueFilter || undefined}
          onClose={() => setEmailDay(null)}
          onSent={msg => { setEmailDay(null); notify(msg) }}
          onError={msg => notify(msg, false)}
        />
      )}
      {shuffleDay && (
        <ShufflePlayersDialog
          date={shuffleDay}
          courseId={venueFilter || undefined}
          onClose={() => setShuffleDay(null)}
          onCopied={msg => notify(msg)}
          onError={msg => notify(msg, false)}
        />
      )}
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
