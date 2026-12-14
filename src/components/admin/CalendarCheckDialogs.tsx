'use client'

// Admin → Calendar's two checks, each previewed with boxes to tick and nothing
// changed until Greg says so:
//   CalendarHostsDialog        Aviara events the lead host isn't hosting
//                              (POST /api/calendar/manage/hosts)
//   CalendarOldBookingsDialog  old bookings ahead that aren't on the calendar
//                              (POST /api/calendar/manage/old-bookings)

import { useEffect, useState } from 'react'
import { AdminButton } from '@/components/admin/AdminUI'
import { formatTeeTime } from '@/lib/utils'

interface Props {
  onClose: () => void
  onSaved: (msg: string) => void
  onError: (msg: string) => void
}

const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`
const when = (date: string, time: string) =>
  `${new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })}, ${formatTeeTime(time).toUpperCase()}`

async function post(path: string, body: object): Promise<{ ok: boolean; json: Record<string, unknown> }> {
  try {
    const res = await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    return { ok: res.ok, json: await res.json().catch(() => ({})) }
  } catch {
    return { ok: false, json: {} }
  }
}

function Frame({ title, intro, onClose, children }: { title: string; intro: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="popup-layer fixed inset-0 z-40 flex items-end justify-center sm:items-center">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/30" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-label={title} className="popup-panel relative w-full max-w-2xl overflow-y-auto rounded-t-2xl bg-white p-5 sm:rounded-2xl">
        <h2 className="mb-2 text-lg font-semibold text-gray-900">{title}</h2>
        <p className="mb-3 text-xs text-gray-500">{intro}</p>
        {children}
      </div>
    </div>
  )
}

function useTicks() {
  const [ticked, setTicked] = useState<Set<string>>(new Set())
  const toggle = (id: string) => setTicked(prev => {
    const next = new Set(prev)
    if (!next.delete(id)) next.add(id)
    return next
  })
  return { ticked, setTicked, toggle }
}

// ---- Hosts --------------------------------------------------------------------

interface HostRow { id: string; date: string; tee_time: string; host: string | null; lead: string; note: string | null; tick: boolean }

const HOST_NOTES: Record<string, string> = {
  full: 'No slot free: this would make it one over.',
  second_slot: 'Takes a second slot that day, one fewer for members.',
  guests: 'You’re signed up here with guests, so this one is left as it is.',
  other_host: 'Tick to replace this host.',
}

export function CalendarHostsDialog({ onClose, onSaved, onError }: Props) {
  const [list, setList] = useState<HostRow[] | null>(null)
  const [busy, setBusy] = useState(false)
  const { ticked, setTicked, toggle } = useTicks()

  useEffect(() => {
    void post('/api/calendar/manage/hosts', {}).then(({ ok, json }) => {
      if (!ok) { onError('Could not check the hosts'); return onClose() }
      const events = json.events as HostRow[]
      setList(events)
      setTicked(new Set(events.filter(e => e.tick).map(e => e.id)))
    })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  async function save() {
    setBusy(true)
    const { ok, json } = await post('/api/calendar/manage/hosts', { ids: [...ticked] })
    setBusy(false)
    if (!ok) return onError('Could not change every host. Open this again to see what’s left.')
    onSaved(`${plural(Number(json.changed), 'event')} changed`)
  }

  return (
    <Frame
      title="Aviara hosts"
      intro="Events from today on that the lead host isn’t hosting. Ticked ones become the lead host’s. Nobody is notified."
      onClose={onClose}
    >
      {!list ? <p className="text-sm text-gray-400">Checking…</p> : list.length === 0 ? (
        <p className="text-sm text-green-700">The lead host hosts every event.</p>
      ) : (
        <ul className="max-h-96 divide-y divide-gray-100 overflow-y-auto text-sm">
          {list.map(e => (
            <li key={e.id} className="py-2">
              <label className="flex gap-3">
                <input type="checkbox" className="mt-1" disabled={e.note === 'guests'} checked={ticked.has(e.id)} onChange={() => toggle(e.id)} />
                <span className="min-w-0">
                  <span className="text-gray-900">{when(e.date, e.tee_time)}</span>
                  <span className="block text-xs text-gray-500">Host now: {e.host ?? 'none'}</span>
                  {e.note && <span className="block text-xs text-amber-700">{HOST_NOTES[e.note]}</span>}
                </span>
              </label>
            </li>
          ))}
        </ul>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <AdminButton label="Close" variant="ghost" onClick={onClose} />
        {!!list?.length && <AdminButton label={busy ? 'Saving…' : `Make ${list[0]?.lead} host of ${ticked.size}`} disabled={busy || !ticked.size} onClick={() => void save()} />}
      </div>
    </Frame>
  )
}

// ---- Old bookings -------------------------------------------------------------

interface OldGroup {
  key: string
  venue: string
  at_synced_venue: boolean
  date: string
  tee_time: string
  new_event: boolean
  after: number
  slots: number
  seats: { name: string; state: 'on' | 'waiting' | 'cancelled' | 'missing' | 'manual' }[]
}

interface LinkRow { id: string; name: string; venue: string; date: string; old_time: string; calendar_time: string | null }

const SEAT_NOTES = {
  on: 'already on the calendar',
  waiting: 'only on the waitlist on the calendar',
  cancelled: 'cancelled on the calendar, so not added',
  missing: 'not on the calendar',
  manual: 'not on the calendar; can’t be added here',
} as const

export function CalendarOldBookingsDialog({ onClose, onSaved, onError }: Props) {
  const [list, setList] = useState<OldGroup[] | null>(null)
  const [checked, setChecked] = useState(0)
  const [link, setLink] = useState<LinkRow[]>([])
  const [busy, setBusy] = useState(false)
  const { ticked, setTicked, toggle } = useTicks()

  useEffect(() => {
    void post('/api/calendar/manage/old-bookings', {}).then(({ ok, json }) => {
      if (!ok) { onError('Could not check the old bookings'); return onClose() }
      const groups = json.groups as OldGroup[]
      setList(groups)
      setChecked(Number(json.checked))
      setLink((json.link ?? []) as LinkRow[])
      // Aviara's tee times are the club's: a new one there is Greg's call.
      setTicked(new Set(groups
        .filter(g => g.seats.some(s => s.state === 'missing') && !(g.new_event && g.at_synced_venue) && (g.new_event || g.after <= g.slots))
        .map(g => g.key)))
    })
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  async function save() {
    setBusy(true)
    const { ok, json } = await post('/api/calendar/manage/old-bookings', { keys: [...ticked] })
    setBusy(false)
    if (!ok) return onError('Could not add them. Open this again to see what’s left.')
    const failed = json.failed as string[]
    if (failed.length) return onError(`${plural(Number(json.added), 'player')} added. Not added: ${failed.join(', ')}. Open this again to see what’s left.`)
    onSaved(`${plural(Number(json.added), 'player')} added to the calendar`)
  }

  async function linkThem() {
    setBusy(true)
    const { ok, json } = await post('/api/calendar/manage/old-bookings', { link: link.map(l => l.id) })
    setBusy(false)
    if (!ok) return onError('Could not link them all. Open this again to see what’s left.')
    onSaved(`${plural(Number(json.linked), 'old booking')} linked to the calendar`)
  }

  return (
    <Frame
      title="Check old bookings"
      intro="Rounds from today on under Past bookings whose players aren’t all on the calendar. Ticked ones have their missing players added. Nobody is notified."
      onClose={onClose}
    >
      {!list ? <p className="text-sm text-gray-400">Checking…</p> : list.length === 0 ? (
        <p className="text-sm text-green-700">
          {checked ? 'Everyone on an old booking ahead is on the calendar.' : 'Every old booking ahead has been moved to the calendar.'}
        </p>
      ) : (
        <ul className="max-h-96 divide-y divide-gray-100 overflow-y-auto text-sm">
          {list.map(g => {
            const can = g.seats.some(s => s.state === 'missing')
            return (
              <li key={g.key} className="py-2">
                <label className="flex gap-3">
                  <input type="checkbox" className="mt-1" disabled={!can} checked={ticked.has(g.key)} onChange={() => toggle(g.key)} />
                  <span className="min-w-0">
                    <span className="text-gray-900">{when(g.date, g.tee_time)}, {g.venue}</span>
                    {g.seats.map((s, i) => (
                      <span key={i} className={`block text-xs ${s.state === 'missing' ? 'font-medium text-gray-800' : 'text-gray-500'}`}>{s.name}: {SEAT_NOTES[s.state]}</span>
                    ))}
                    {can && (
                      <span className="block text-xs text-amber-700">
                        {g.new_event
                          ? `No event near this time. A new, tentative one would be made${g.at_synced_venue ? '; check Aviara has the tee time first' : ''}.`
                          : g.after > g.slots ? `Its event would have ${g.after} players for ${g.slots} slots.` : null}
                      </span>
                    )}
                  </span>
                </label>
              </li>
            )
          })}
        </ul>
      )}
      {!!list && link.length > 0 && (
        <div className="mt-4 rounded-xl border border-gray-200 p-3 text-sm">
          <p className="text-gray-800">On the calendar, but the old booking isn’t linked to it, so a reminder could go twice. Linking stops the old one’s; nothing else changes.</p>
          <ul className="my-2 max-h-40 overflow-y-auto text-xs text-gray-600">
            {link.map(l => (
              <li key={l.id}>
                {l.name}: {when(l.date, l.old_time)}, {l.venue}
                {l.calendar_time && l.calendar_time.slice(0, 5) !== l.old_time.slice(0, 5) && ` (calendar: ${formatTeeTime(l.calendar_time).toUpperCase()})`}
              </li>
            ))}
          </ul>
          <AdminButton label={busy ? 'Working…' : `Link ${plural(link.length, 'old booking')}`} size="sm" disabled={busy} onClick={() => void linkThem()} />
        </div>
      )}
      <div className="mt-4 flex justify-end gap-2">
        <AdminButton label="Close" variant="ghost" onClick={onClose} />
        {!!list?.length && <AdminButton label={busy ? 'Adding…' : `Add from ${plural(ticked.size, 'tee time')}`} disabled={busy || !ticked.size} onClick={() => void save()} />}
      </div>
    </Frame>
  )
}
