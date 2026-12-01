'use client'

// Host → My Events: the community calendar's events at the venues this Host is
// approved for. They post, edit, confirm and cancel the ones they host, and see
// who's playing; other hosts' events there are shown without buttons. Adding or
// removing players is for admins (Greg, 2026-11-30).
// API: /api/calendar/manage (as=host). Rules: src/lib/communities/permissions.ts.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { AdminPageHeader, AdminButton, AdminCard } from '@/components/admin/AdminUI'
import { ContentLoader } from '@/components/ui/Loading'
import EventPhotos from '@/components/host/EventPhotos'
import ProposeClub from '@/components/host/ProposeClub'
import { EventDialog, EventRowCard, SeriesDialog, field, fmtDate, hhmm, labelText, type ManagedEvent, type Person, type Venue } from '@/components/calendar/ManageEvents'

export default function HostEventsPage() {
  // The device's own day: the UTC one is already tomorrow on a California evening.
  const today = new Date().toLocaleDateString('en-CA')
  const [from, setFrom] = useState(today)
  const [mineOnly, setMineOnly] = useState(true)
  const [showCancelled, setShowCancelled] = useState(false)
  const [me, setMe] = useState('')
  const [events, setEvents] = useState<ManagedEvent[]>([])
  const [venues, setVenues] = useState<Venue[]>([])
  const [hostOptions, setHostOptions] = useState<Record<string, Person[]>>({})
  const [defaultHosts, setDefaultHosts] = useState<Record<string, string>>({})
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null)
  const [editing, setEditing] = useState<ManagedEvent | 'new' | null>(null)
  const [seriesOpen, setSeriesOpen] = useState(false)
  const [clubOpen, setClubOpen] = useState(false)

  const notify = (msg: string, ok = true) => {
    setToast({ msg, ok })
    setTimeout(() => setToast(null), 5000)
  }

  const load = useCallback(async () => {
    try {
      const to = new Date(Date.parse(`${from}T00:00:00Z`) + 120 * 864e5).toISOString().slice(0, 10)
      const res = await fetch(`/api/calendar/manage?as=host&from=${from}&to=${to}`)
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Could not load your events')
      setMe(json.me)
      setEvents(json.events)
      setVenues(json.venues)
      setHostOptions(json.hostOptions)
      setDefaultHosts(json.defaultHosts ?? {})
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load your events')
    } finally {
      setLoading(false)
    }
  }, [from])

  useEffect(() => { void load() }, [load])

  const byDate = useMemo(() => {
    const map = new Map<string, ManagedEvent[]>()
    events
      .filter(e => (!mineOnly || e.host_member_id === me) && (showCancelled || e.status !== 'cancelled'))
      .forEach(e => map.set(e.event_date, [...(map.get(e.event_date) ?? []), e]))
    return [...map.entries()]
  }, [events, mineOnly, me, showCancelled])

  async function cancelEvent(e: ManagedEvent) {
    const who = e.players.length
    const warn = who > 0 ? `\n\n${who} member${who === 1 ? ' is' : 's are'} signed up. They'll each get an email and a push saying it's cancelled.` : ''
    if (!window.confirm(`Cancel your ${hhmm(e.actual_tee_time ?? e.tee_time)} event at ${e.venue_name} on ${fmtDate(e.event_date)}?${warn}`)) return
    const res = await fetch(`/api/calendar/manage/${e.id}`, { method: 'DELETE' })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) return notify(json.error ?? 'Could not cancel', false)
    notify('Event cancelled')
    void load()
  }

  const dialogProps = { venues, hostOptions, defaultHosts, hostLocked: true, onError: (msg: string) => notify(msg, false) }

  return (
    <div className="mx-auto max-w-4xl p-4 sm:p-8">
      <AdminPageHeader title="My Events" description="Events you host on the LinkUp calendar. Grey is tentative; blue is confirmed with the course." />

      {toast && (
        <div role="status" className={`fixed top-6 right-6 z-[60] max-w-sm rounded-xl px-4 py-3 text-sm font-medium shadow-lg ${toast.ok ? 'bg-green-900 text-white' : 'bg-red-600 text-white'}`}>
          {toast.msg}
        </div>
      )}

      <EventPhotos onToast={notify} />

      {loading ? (
        <ContentLoader />
      ) : error ? (
        <div className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error} <button type="button" className="underline" onClick={() => void load()}>Try again</button>
        </div>
      ) : venues.length === 0 ? (
        <AdminCard>
          <div className="space-y-4 py-6 text-center text-sm text-gray-600">
            <p>You don’t have a venue yet. Ask LinkUp to add the ones you host at, or send us a club that isn’t listed.</p>
            <AdminButton label="Add a club" onClick={() => setClubOpen(true)} />
          </div>
        </AdminCard>
      ) : (
        <>
          <div className="mb-5 flex flex-wrap items-end gap-3">
            <label className="block">
              <span className={labelText}>From</span>
              <input type="date" className={field} value={from} onChange={e => setFrom(e.target.value || today)} />
            </label>
            <label className="block">
              <span className={labelText}>Show</span>
              <select className={field} value={mineOnly ? 'mine' : 'all'} onChange={e => setMineOnly(e.target.value === 'mine')}>
                <option value="mine">Events I host</option>
                <option value="all">All at my venues</option>
              </select>
            </label>
            <label className="flex items-center gap-2 pb-2.5 text-sm text-gray-600">
              <input type="checkbox" checked={showCancelled} onChange={e => setShowCancelled(e.target.checked)} />
              Show cancelled
            </label>
            <div className="flex flex-wrap gap-2 sm:ml-auto">
              <AdminButton label="Add a club" variant="ghost" onClick={() => setClubOpen(true)} />
              <AdminButton label="Repeating series" variant="ghost" onClick={() => setSeriesOpen(true)} />
              <AdminButton label="+ New event" onClick={() => setEditing('new')} />
            </div>
          </div>

          {byDate.length === 0 ? (
            <p className="text-sm text-gray-500">No events in these 120 days.</p>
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
          <p className="mt-6 text-xs text-gray-500">To add or remove a player, or answer a late booking, contact LinkUp.</p>
        </>
      )}

      {editing && (
        <EventDialog
          {...dialogProps}
          event={editing === 'new' ? null : editing}
          onPlayersChanged={() => void load()}
          onClose={() => setEditing(null)}
          onSaved={msg => { setEditing(null); notify(msg); void load() }}
        />
      )}
      {seriesOpen && (
        <SeriesDialog {...dialogProps} onClose={() => setSeriesOpen(false)} onSaved={msg => { setSeriesOpen(false); notify(msg); void load() }} />
      )}
      {clubOpen && (
        <ProposeClub onClose={() => setClubOpen(false)} onSaved={msg => { setClubOpen(false); notify(msg) }} onError={msg => notify(msg, false)} />
      )}
    </div>
  )
}
