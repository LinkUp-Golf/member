'use client'

// The members' community calendar (Release 2/3 of the community calendar).
// The top of the screen is the month: every event in the member's community
// on one grid (EventMonthGrid — the same grid Book had before the switch-over).
// Dates carry the faces of who's signed up; tapping a day shows one "Who's
// playing" list per venue (every foursome together, WhosPlayingList) and that
// day's events underneath, where members join. Blue =
// confirmed with the course, grey = tentative but bookable. Filters (venue,
// open slots, group size, a member's name, My rounds) narrow the grid and the
// day together. Join, bring guests (src/lib/events/guests.ts), join the waitlist when full,
// take an open slot from the waitlist, cancel.
// Less than 72 hours before the tee time, taking a slot is a late request:
// held, shown as awaiting confirmation, and confirmed or cancelled by an admin
// after checking with the club (LATE_REQUEST_MESSAGE is Greg's wording).
//
// Data: GET /api/calendar?from&to (one month at a time); actions:
// POST /api/calendar/[id]/{join,claim,cancel}.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { Search, SlidersHorizontal } from 'lucide-react'
import Link from 'next/link'
import { addMonths, endOfMonth, format, startOfMonth } from 'date-fns'
import AppShell from '@/components/layout/AppShell'
import { MY_BOOKINGS_PATH } from '@/lib/constants'
import CommunityFilter from '@/components/communities/CommunityFilter'
import { inCommunity, useCommunity } from '@/hooks/useCommunity'
import EventMonthGrid, { type EventDayVenue } from '@/components/calendar/EventMonthGrid'
import { WhosPlayingList } from '@/components/calendar/EventFaces'
import { buildVenueColours } from '@/components/calendar/venue-colours'
import { dayFaces, venueDays, type DayPlayer, type EventPlayer } from '@/lib/events/day-players'
import { formatTeeTime } from '@/lib/utils'
import { ClubRulesDetails, ClubRulesList } from '@/components/venues/ClubRules'
import { clubRulesLines } from '@/lib/venues/club-rules'
import { JOIN_REFUSAL_MESSAGES, LATE_REQUEST_MESSAGE, type JoinRefusal } from '@/lib/events/rules'
import PopupPortal from '@/components/ui/PopupPortal'

interface CalendarEvent {
  id: string
  event_date: string
  tee_time: string
  posted_tee_time: string
  confirmed: boolean
  foursomes: number
  price: number | null
  notes: string | null
  venue: { id: string; name: string; short_name?: string; city: string | null; address: string | null; community_id?: string | null; club_rules?: string | null }
  host_name: string | null
  slots_total: number
  slots_taken: number
  slots_open: number
  waitlisted: number
  players: EventPlayer[]
  /** The most guests a member may name here; past guests_free they need approval. */
  max_guests: number
  guests_free: number
  /** They already have a guest at another round that month. */
  guest_used_this_month: boolean
  mine: null | {
    registration_id: string
    status: 'joined' | 'waitlisted'
    guests: number
    guests_requested: number
    awaiting_confirmation: boolean
    cancel_terms: 'free_tentative' | 'free_changed' | 'policy'
    can_claim: boolean
  }
  is_host: boolean
  late_request: boolean
  join: { ok: true; status: 'joined' | 'waitlisted' } | { ok: false; reason: JoinRefusal }
}

type SlotsFilter = 'any' | '1' | '2' | '4'
type SizeFilter = 'any' | 'small' | 'large'

const muted = { color: 'rgba(0,38,105,0.45)' }
const input = 'w-full rounded-xl border bg-white px-3 py-2.5 text-sm outline-none'
const border = { borderColor: 'rgba(0,38,105,0.1)' }

function fmtDate(date: string): string {
  return new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC' })
}

const POLICY_TEXT = 'The cancellation policy applies: free up to 2 days before, 50% of the price the day before, 100% on the day.'

const iso = (d: Date) => format(d, 'yyyy-MM-dd')

export default function CalendarPage() {
  const today = useMemo(() => iso(new Date()), [])
  const [month, setMonth] = useState(() => startOfMonth(new Date()))
  const [selected, setSelected] = useState<string | null>(null)
  const [venue, setVenue] = useState('')
  const [slots, setSlots] = useState<SlotsFilter>('any')
  const [size, setSize] = useState<SizeFilter>('any')
  const [who, setWho] = useState('')
  const [mineOnly, setMineOnly] = useState(false)
  const [filtersOpen, setFiltersOpen] = useState(false)
  const [events, setEvents] = useState<CalendarEvent[]>([])
  const [selfId, setSelfId] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null)
  const [joining, setJoining] = useState<CalendarEvent | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  // One community at a time: the member's own unless they switch (useCommunity).
  const community = useCommunity()

  // One month at a time, never before today (the API refuses the past anyway).
  const monthStart = iso(month)
  const monthKey = monthStart.slice(0, 7)
  const from = monthStart < today ? today : monthStart
  const to = iso(endOfMonth(month))

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/calendar?from=${from}&to=${to}`)
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Could not load the calendar')
      setEvents(json.events)
      setSelfId(json.member_id ?? null)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the calendar')
    } finally {
      setLoading(false)
    }
  }, [from, to])

  useEffect(() => { setLoading(true); void load() }, [load])

  const communityEvents = useMemo(
    () => events.filter(e => inCommunity(e.venue.community_id, community.selected, community.enabled)),
    [events, community.selected, community.enabled],
  )

  const venues = useMemo(() => {
    const map = new Map(communityEvents.map(e => [e.venue.id, e.venue.name]))
    return [...map.entries()].sort((a, b) => a[1].localeCompare(b[1]))
  }, [communityEvents])

  // Colours follow the venue list sorted by name, so filtering never re-colours.
  const colourByVenue = useMemo(() => buildVenueColours(venues.map(([id]) => id)), [venues])

  const shown = useMemo(() => {
    const q = who.trim().toLowerCase()
    return communityEvents.filter(e => {
      if (mineOnly && !e.mine && !e.is_host) return false
      if (venue && e.venue.id !== venue) return false
      if (slots !== 'any' && e.slots_open < Number(slots)) return false
      if (size === 'small' && e.slots_taken > 4) return false
      if (size === 'large' && e.slots_taken < 5) return false
      if (q && !e.players.some(p => p.name.toLowerCase().includes(q))) return false
      return true
    })
  }, [communityEvents, venue, slots, size, who, mineOnly])

  // The grid's days: one entry per venue per day, its events added up.
  const days = useMemo(() => {
    const out: Record<string, EventDayVenue[]> = {}
    for (const e of shown) {
      const list = (out[e.event_date] ??= [])
      let v = list.find(x => x.venueId === e.venue.id)
      if (!v) {
        v = { venueId: e.venue.id, venueName: e.venue.name, shortName: e.venue.short_name || e.venue.name, bookedSpots: 0, totalSpots: 0, openSpots: 0, mine: false }
        list.push(v)
      }
      v.bookedSpots += e.slots_taken
      v.totalSpots += e.slots_total
      v.openSpots += e.slots_open
      if (e.is_host || e.mine) v.mine = true
    }
    return out
  }, [shown])

  // Who's on each date, for the faces above it.
  const faces = useMemo(() => {
    const byDate: Record<string, CalendarEvent[]> = {}
    for (const e of shown) (byDate[e.event_date] ??= []).push(e)
    const out: Record<string, DayPlayer[]> = {}
    for (const date of Object.keys(byDate)) out[date] = dayFaces(byDate[date]!, selfId)
    return out
  }, [shown, selfId])

  // Land on a day: keep the one picked while it's in this month, otherwise the
  // first day from today with an event, so there's something under the grid
  // before the first tap.
  useEffect(() => {
    if (loading) return
    if (selected && selected.slice(0, 7) === monthKey && selected >= today) return
    const first = Object.keys(days).filter(d => d >= today && d.slice(0, 7) === monthKey).sort()[0]
    setSelected(first ?? null)
  }, [loading, days, monthKey, today, selected])

  const dayEvents = useMemo(
    () => (selected ? shown.filter(e => e.event_date === selected) : []),
    [shown, selected],
  )

  const dayVenues = useMemo(() => venueDays(dayEvents, selfId), [dayEvents, selfId])

  const activeFilters = [venue !== '', slots !== 'any', size !== 'any', who.trim() !== ''].filter(Boolean).length
  const narrowed = mineOnly || activeFilters > 0
  function clearFilters() { setVenue(''); setSlots('any'); setSize('any'); setWho('') }

  async function act(e: CalendarEvent, action: 'join' | 'claim' | 'cancel', body?: unknown) {
    setBusy(e.id)
    const res = await fetch(`/api/calendar/${e.id}/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body ?? {}),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(null)
    if (!res.ok) {
      setMessage({ text: json.error ?? 'Something went wrong. Please try again.', ok: false })
    } else if (json.registration?.awaiting_confirmation) {
      setMessage({ ok: true, text: LATE_REQUEST_MESSAGE })
    } else if (action === 'join') {
      const waitlisted = json.registration?.status === 'waitlisted'
      setMessage({
        ok: true,
        text: waitlisted
          ? 'You’re on the waitlist. If a slot opens, everyone waiting is told at once; the first to take it gets it.'
          : e.confirmed
            ? 'You’re in.'
            : 'You’re in, tentatively. This event isn’t confirmed with the course yet; you’ll hear when it is, and you can cancel free until then.',
      })
    } else if (action === 'claim') {
      setMessage({ ok: true, text: 'The slot is yours.' })
    } else {
      setMessage({ ok: true, text: 'Cancelled.' })
    }
    setJoining(null)
    void load()
  }

  function cancel(e: CalendarEvent) {
    if (!e.mine) return
    const terms = e.mine.status === 'waitlisted'
      ? 'You’ll leave the waitlist.'
      : e.mine.cancel_terms === 'policy' ? POLICY_TEXT : 'Cancelling is free.'
    if (window.confirm(`Cancel your place at ${e.venue.name} on ${fmtDate(e.event_date)}?\n\n${terms}`)) void act(e, 'cancel')
  }

  return (
    <AppShell title="Calendar" description="Events you can join">
      <div className="mx-auto w-full max-w-3xl px-5 pb-10">
        {/* All events, or only the ones I'm in (joined, waitlisted or hosting). */}
        <div className="flex flex-wrap items-center gap-2 pt-4" role="group" aria-label="Which events">
          <button type="button" aria-pressed={!mineOnly} onClick={() => setMineOnly(false)} className={`chip ${!mineOnly ? 'active' : ''}`}>All events</button>
          <button type="button" aria-pressed={mineOnly} onClick={() => setMineOnly(true)} className={`chip ${mineOnly ? 'active' : ''}`}>My rounds</button>
          <button
            type="button"
            aria-expanded={filtersOpen}
            onClick={() => setFiltersOpen(o => !o)}
            className={`chip ml-auto inline-flex items-center gap-1.5 ${filtersOpen || activeFilters ? 'active' : ''}`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            Filters{activeFilters ? ` (${activeFilters})` : ''}
          </button>
        </div>

        {filtersOpen && (
          <div className="mt-3 rounded-2xl border bg-white p-3" style={border}>
            <CommunityFilter layout="inline" />
            <div className="mt-3 grid grid-cols-1 gap-2.5 sm:grid-cols-3">
              <label>
                <span className="text-xs font-semibold" style={muted}>Venue</span>
                <select className={input} style={border} value={venue} onChange={e => setVenue(e.target.value)}>
                  <option value="">All venues</option>
                  {venues.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>
              </label>
              <label>
                <span className="text-xs font-semibold" style={muted}>Open slots</span>
                <select className={input} style={border} value={slots} onChange={e => setSlots(e.target.value as SlotsFilter)}>
                  <option value="any">Any</option>
                  <option value="1">At least 1</option>
                  <option value="2">At least 2</option>
                  <option value="4">At least 4</option>
                </select>
              </label>
              <label>
                <span className="text-xs font-semibold" style={muted}>Group size</span>
                <select className={input} style={border} value={size} onChange={e => setSize(e.target.value as SizeFilter)}>
                  <option value="any">Any</option>
                  <option value="small">Small (up to 4 signed up)</option>
                  <option value="large">Larger (5 or more)</option>
                </select>
              </label>
            </div>
            <div className="mt-2.5 flex items-center gap-2.5 rounded-xl border bg-white px-4 py-2.5" style={border}>
              <Search className="h-4 w-4" style={muted} />
              <input type="search" placeholder="Find events a member is playing in…" className="flex-1 bg-transparent text-sm outline-none" value={who} onChange={e => setWho(e.target.value)} />
            </div>
            {activeFilters > 0 && (
              <button type="button" className="mt-2 text-xs font-semibold text-green-800 underline" onClick={clearFilters}>Clear filters</button>
            )}
          </div>
        )}

        {/* The month */}
        <div className="mt-4">
          <EventMonthGrid
            month={month}
            days={days}
            faces={faces}
            colourByVenue={colourByVenue}
            loading={loading}
            todayIso={today}
            selectedDate={selected}
            onSelectDate={setSelected}
            onMonthChange={m => setMonth(startOfMonth(m))}
            canGoPrev={monthStart > today}
          />
        </div>

        {message && (
          <div className={`mt-4 rounded-xl px-4 py-3 text-sm ${message.ok ? 'bg-green-50 text-green-900' : 'bg-red-50 text-red-700'}`} role="status">
            {message.text}
            <button type="button" className="ml-2 underline" onClick={() => setMessage(null)}>Dismiss</button>
          </div>
        )}

        {/* The day picked on the grid */}
        <div className="mt-5">
          {error ? (
            <p className="text-sm text-red-700">{error} <button type="button" className="underline" onClick={() => void load()}>Try again</button></p>
          ) : loading ? null : selected ? (
            <section>
              <h2 className="mb-2 text-sm font-bold" style={{ color: 'var(--color-green-900)' }}>{fmtDate(selected)}</h2>
              {dayEvents.length > 0 ? (
                <>
                  <div className="space-y-2.5">
                    {dayVenues.map(v => <WhosPlayingList key={`${selected}:${v.venueId}`} day={v} />)}
                  </div>
                  {narrowed && (
                    <p className="mt-2 text-xs" style={muted}>Showing only the tee times that match your filters.</p>
                  )}
                  <div className="mb-2.5 mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs" style={muted}>
                    <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-blue-600" /> Confirmed with the course</span>
                    <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-full bg-gray-400" /> Tentative: time may change</span>
                  </div>
                  <div className="space-y-2.5">
                    {dayEvents.map(e => (
                      <EventCard
                        key={e.id}
                        event={e}
                        busy={busy === e.id}
                        onJoin={() => setJoining(e)}
                        onClaim={() => void act(e, 'claim')}
                        onCancel={() => cancel(e)}
                      />
                    ))}
                  </div>
                </>
              ) : (
                <div className="card card-pad py-8 text-center">
                  <p className="text-sm" style={muted}>
                    {narrowed ? 'Nothing on this day matches your filters.' : 'No events on this day.'}
                  </p>
                  <p className="mt-1 text-xs" style={muted}>Pick a day with a venue on it above.</p>
                </div>
              )}
            </section>
          ) : (
            <div className="card card-pad py-8 text-center">
              <p className="text-sm" style={muted}>
                {narrowed
                  ? `Nothing matches your filters in ${format(month, 'MMMM')}.`
                  : `No events in ${format(month, 'MMMM')} yet.`}
              </p>
              <button type="button" className="btn btn-outline btn-sm mt-4" onClick={() => setMonth(m => addMonths(m, 1))}>
                Try {format(addMonths(month, 1), 'MMMM')}
              </button>
            </div>
          )}
        </div>

        <p className="mt-6 text-center">
          <Link href={MY_BOOKINGS_PATH} className="text-xs underline" style={muted}>Rounds booked before the calendar</Link>
        </p>
      </div>

      {joining && (
        <JoinDialog event={joining} busy={busy === joining.id} onClose={() => setJoining(null)} onJoin={(names, note) => void act(joining, 'join', { guest_names: names, guest_note: note })} />
      )}
    </AppShell>
  )
}

function EventCard({ event: e, busy, onJoin, onClaim, onCancel }: {
  event: CalendarEvent; busy: boolean; onJoin: () => void; onClaim: () => void; onCancel: () => void
}) {
  const tone = e.confirmed ? 'border-blue-200 bg-blue-50' : 'border-gray-200 bg-gray-100'
  const moved = e.tee_time !== e.posted_tee_time
  // A tap anywhere on a card the member can join opens the Join sheet, as a
  // tee time did on the old Book screen. Members (Felix on an iPhone, Dec 2026)
  // tapped the time and took the card for broken when only the button answered.
  // Cards with Cancel / Take the open slot stay inert, so those buttons are
  // never set off by a stray tap.
  const joinable = !e.is_host && !e.mine && e.join.ok && !busy
  return (
    // The card's tap is a touch convenience; keyboard and screen-reader users
    // have the Join button inside it, so the card itself takes no focus.
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-static-element-interactions
    <div
      className={`rounded-2xl border p-4 ${tone} ${joinable ? 'cursor-pointer active:opacity-80' : ''}`}
      onClick={joinable ? onJoin : undefined}
    >
      <div className="flex items-start justify-between gap-3">
        <div>
          <p className="text-lg font-semibold" style={{ color: 'var(--color-green-900)' }}>
            {formatTeeTime(e.tee_time)}
            {moved && <span className="ml-2 text-xs font-normal" style={muted}>was {formatTeeTime(e.posted_tee_time)}</span>}
          </p>
          <p className="text-sm font-medium" style={{ color: 'var(--color-green-900)' }}>{e.venue.name}</p>
          <p className="text-xs" style={muted}>
            {e.host_name ? `Host: ${e.host_name}` : 'No host'}
            {e.price !== null && ` · $${Number(e.price).toFixed(2).replace(/\.00$/, '')}, paid at the club`}
          </p>
        </div>
        <span className={`shrink-0 rounded-full px-2.5 py-0.5 text-xs font-medium ${e.confirmed ? 'bg-blue-600 text-white' : 'bg-gray-300 text-gray-700'}`}>
          {e.confirmed ? 'Confirmed' : 'Tentative'}
        </span>
      </div>

      <p className="mt-2 text-sm" style={{ color: 'var(--color-green-900)' }}>
        {e.slots_taken} signed up · {e.slots_open} slot{e.slots_open === 1 ? '' : 's'} open
        {e.waitlisted > 0 && ` · ${e.waitlisted} waiting`}
      </p>
      {e.notes && <p className="mt-1 text-xs italic" style={muted}>{e.notes}</p>}
      <ClubRulesDetails rules={e.venue.club_rules} venueName={e.venue.name} />

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {e.is_host ? (
          <span className="text-sm font-medium text-blue-800">You’re hosting</span>
        ) : e.mine?.status === 'joined' && e.mine.awaiting_confirmation ? (
          <>
            <span className="text-sm font-medium text-amber-800">Tentative: awaiting confirmation with the club</span>
            <button type="button" disabled={busy} onClick={onCancel} className="ml-auto rounded-xl px-3 py-1.5 text-sm text-red-700 hover:bg-red-50">Cancel</button>
            <p className="w-full text-xs" style={muted}>{LATE_REQUEST_MESSAGE}</p>
            {e.mine.guests_requested > 0 && (
              <p className="w-full text-xs text-amber-800">
                {e.mine.guests_requested === 1 ? '1 guest is' : `${e.mine.guests_requested} guests are`} tentative until the host or LinkUp approves.
              </p>
            )}
          </>
        ) : e.mine?.status === 'joined' ? (
          <>
            <span className="text-sm font-medium text-green-800">You’re in{e.mine.guests ? ` (+${e.mine.guests} guest${e.mine.guests === 1 ? '' : 's'})` : ''}{!e.confirmed && ', tentatively'}</span>
            <button type="button" disabled={busy} onClick={onCancel} className="ml-auto rounded-xl px-3 py-1.5 text-sm text-red-700 hover:bg-red-50">Cancel</button>
            {e.mine.guests_requested > 0 && (
              <p className="w-full text-xs text-amber-800">
                {e.mine.guests_requested === 1 ? '1 guest is' : `${e.mine.guests_requested} guests are`} tentative until the host or LinkUp approves.
              </p>
            )}
          </>
        ) : e.mine?.status === 'waitlisted' ? (
          <>
            <span className="text-sm font-medium text-amber-800">On the waitlist</span>
            {e.mine.can_claim && e.late_request && (
              <p className="w-full text-xs" style={muted}>{LATE_REQUEST_MESSAGE}</p>
            )}
            {e.mine.can_claim && (
              <button type="button" disabled={busy} onClick={onClaim} className="rounded-xl bg-green-900 px-3 py-1.5 text-sm font-semibold text-white">Take the open slot</button>
            )}
            <button type="button" disabled={busy} onClick={onCancel} className="ml-auto rounded-xl px-3 py-1.5 text-sm text-red-700 hover:bg-red-50">Leave waitlist</button>
          </>
        ) : e.join.ok ? (
          <button
            type="button"
            disabled={busy}
            onClick={ev => { ev.stopPropagation(); onJoin() }}
            className="w-full rounded-xl bg-green-900 px-5 py-3 text-base font-semibold text-white sm:w-auto sm:py-2 sm:text-sm"
          >
            {e.join.status === 'waitlisted' ? 'Join the waitlist' : 'Join'}
          </button>
        ) : (
          <span className="text-sm" style={muted}>{JOIN_REFUSAL_MESSAGES[e.join.reason]}</span>
        )}
      </div>
    </div>
  )
}

function JoinDialog({ event: e, busy, onClose, onJoin }: {
  event: CalendarEvent; busy: boolean; onClose: () => void; onJoin: (guestNames: string[], guestNote: string) => void
}) {
  const [guestNote, setGuestNote] = useState('')
  const [guests, setGuests] = useState<string[]>([])
  const full = e.join.ok && e.join.status === 'waitlisted'
  const canAddGuest = guests.length < e.max_guests
  const toApprove = Math.max(0, guests.length - e.guests_free)
  return (
    <PopupPortal>
    <div className="popup-layer fixed inset-0 z-50 flex items-end justify-center sm:items-center">
      <button type="button" aria-label="Close" className="absolute inset-0 bg-black/30" onClick={onClose} />
      <div role="dialog" aria-modal="true" aria-label="Join event" className="popup-panel relative w-full max-w-md rounded-t-2xl bg-white p-5 sm:rounded-2xl">
        <h2 className="text-lg font-semibold" style={{ color: 'var(--color-green-900)' }}>
          {full ? 'Join the waitlist' : 'Join this event'}
        </h2>
        <p className="mt-1 text-sm" style={muted}>{e.venue.name} · {fmtDate(e.event_date)} · {formatTeeTime(e.tee_time)}</p>

        {e.late_request && !full && (
          <div className="mt-3 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
            <strong>Tentative.</strong> {LATE_REQUEST_MESSAGE}
          </div>
        )}
        {!e.confirmed && !(e.late_request && !full) && (
          <div className="mt-3 rounded-xl bg-gray-100 px-3 py-2.5 text-sm text-gray-700">
            <strong>Tentative.</strong> This event isn’t confirmed with the course yet. The tee time may change, and
            you can cancel free until it’s confirmed. You’ll be told when it is.
          </div>
        )}
        {full && (
          <p className="mt-3 text-sm text-amber-800">It’s full. If a slot opens, everyone waiting is told at once, and the first to take it gets it.</p>
        )}
        {e.price !== null && <p className="mt-3 text-sm" style={{ color: 'var(--color-green-900)' }}>${Number(e.price).toFixed(2).replace(/\.00$/, '')} per player, paid at the club.</p>}

        {clubRulesLines(e.venue.club_rules).length > 0 && (
          <div className="mt-3 max-h-48 overflow-y-auto rounded-xl border px-3 py-2.5" style={{ borderColor: 'rgba(0,38,105,0.1)', color: 'var(--color-green-900)' }}>
            <p className="text-xs font-semibold uppercase tracking-wide" style={muted}>Club rules</p>
            <ClubRulesList rules={e.venue.club_rules} className="mt-1" />
          </div>
        )}

        {e.max_guests > 0 && (
          <div className="mt-3">
            {guests.map((g, i) => (
              <input
                key={i}
                className={`${input} mt-2`}
                style={{ borderColor: 'rgba(0,38,105,0.1)' }}
                placeholder={`Guest ${i + 1} name`}
                value={g}
                onChange={ev => setGuests(gs => gs.map((x, j) => (j === i ? ev.target.value : x)))}
              />
            ))}
            {canAddGuest && (
              <button type="button" className="mt-2 text-sm font-medium text-green-800 underline" onClick={() => setGuests(gs => [...gs, ''])}>
                {guests.length < e.guests_free ? '+ Bring a guest' : '+ Ask to bring a guest'}
              </button>
            )}
            {toApprove > 0 && (
              <p className="mt-2 rounded-xl bg-amber-50 px-3 py-2.5 text-sm text-amber-900">
                {e.guests_free === 0 && !e.guest_used_this_month
                  ? 'This event already has its guest.'
                  : 'Each member can bring one non-member guest a month.'}{' '}
                {guests.length === 1 ? 'Yours is' : toApprove === 1 ? 'The last one is' : `The last ${toApprove} are`} tentative until the host or LinkUp approves. You’ll be told either way.
              </p>
            )}
            {toApprove > 0 && (
              <label className="mt-2 block text-sm" style={{ color: 'var(--color-green-900)' }}>
                Who are you bringing? Tell us if it’s visiting family.
                <input
                  className={`${input} mt-1`}
                  style={{ borderColor: 'rgba(0,38,105,0.1)' }}
                  maxLength={200}
                  placeholder="For example: my brother, visiting from Denver"
                  value={guestNote}
                  onChange={ev => setGuestNote(ev.target.value)}
                />
              </label>
            )}
          </div>
        )}

        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={onClose} className="rounded-xl px-4 py-2 text-sm" style={muted}>Not now</button>
          <button
            type="button"
            disabled={busy || guests.some(g => !g.trim())}
            onClick={() => onJoin(guests.map(g => g.trim()), toApprove > 0 ? guestNote : '')}
            className="rounded-xl bg-green-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
          >
            {busy ? 'Joining…' : full ? 'Join the waitlist' : e.late_request ? 'Request this slot' : 'Join'}
          </button>
        </div>
      </div>
    </div>
    </PopupPortal>
  )
}
