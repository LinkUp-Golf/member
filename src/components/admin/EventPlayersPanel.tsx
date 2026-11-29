'use client'

// Admin → Calendar → Edit event → Players: who's signed up, with Remove, and
// a member search with Add (Greg, 2026-11-29). Adding skips the sign-up rules
// and tells the member they're in; removing tells nobody — not the member and
// not the waitlist — so a swap is quiet. A late request (a slot taken less
// than 72 hours out) shows "Tentative" with Confirm and Cancel: both email the
// member. API: /api/calendar/manage/[id]/members.

import { useCallback, useEffect, useMemo, useState } from 'react'

interface Player { member_id: string; name: string; guests: number; guest_names: string[]; status: string; awaiting_confirmation: boolean }
interface Option { id: string; name: string }

export default function EventPlayersPanel({ eventId, onChanged, onError }: {
  eventId: string
  onChanged?: (msg: string) => void
  onError: (msg: string) => void
}) {
  const [players, setPlayers] = useState<Player[] | null>(null)
  const [members, setMembers] = useState<Option[]>([])
  const [query, setQuery] = useState('')
  const [picked, setPicked] = useState('')
  const [busy, setBusy] = useState(false)
  const [note, setNote] = useState<string | null>(null)

  const load = useCallback(async () => {
    const res = await fetch(`/api/calendar/manage/${eventId}/members`)
    const json = await res.json().catch(() => ({}))
    if (!res.ok) return onError(json.error ?? 'Could not load the players')
    setPlayers(json.players)
    setMembers(json.members)
  }, [eventId, onError])

  useEffect(() => { void load() }, [load])

  const signedUp = useMemo(() => new Set((players ?? []).filter(p => p.status === 'joined').map(p => p.member_id)), [players])
  const matches = useMemo(() => {
    const q = query.trim().toLowerCase()
    if (!q) return []
    return members.filter(m => !signedUp.has(m.id) && m.name.toLowerCase().includes(q)).slice(0, 8)
  }, [members, query, signedUp])

  async function add() {
    if (!picked) return
    setBusy(true)
    const res = await fetch(`/api/calendar/manage/${eventId}/members`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ member_id: picked }),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) return onError(json.error ?? 'Could not add them')
    const name = members.find(m => m.id === picked)?.name ?? 'Member'
    setPicked('')
    setQuery('')
    void load()
    setNote(`${name} added and told they’re in.`)
    onChanged?.(`${name} added`)
  }

  async function answer(p: Player, decision: 'confirm' | 'decline') {
    if (decision === 'decline' && !window.confirm(`Cancel ${p.name}’s booking?

They’ll get an email and push saying it couldn’t be confirmed. Nothing is owed.`)) return
    setBusy(true)
    const res = await fetch(`/api/calendar/manage/${eventId}/members`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ member_id: p.member_id, decision }),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) return onError(json.error ?? 'Could not answer the request')
    void load()
    const msg = decision === 'confirm' ? `${p.name} confirmed and emailed.` : `${p.name}’s booking cancelled and they’ve been emailed.`
    setNote(msg)
    onChanged?.(msg)
  }

  async function remove(p: Player) {
    if (!window.confirm(`Take ${p.name} off this event?\n\nNobody is notified: tell ${p.name} yourself. The waitlist isn’t told either.`)) return
    setBusy(true)
    const res = await fetch(`/api/calendar/manage/${eventId}/members?member_id=${p.member_id}`, { method: 'DELETE' })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) return onError(json.error ?? 'Could not remove them')
    void load()
    setNote(`${p.name} removed. Remember to tell them.`)
    onChanged?.(`${p.name} removed`)
  }

  return (
    <div className="rounded-xl border border-gray-200 p-3">
      <p className="text-sm font-medium text-gray-800">Players</p>
      {note && <p className="mt-1 text-xs text-green-800" role="status">{note}</p>}
      {players === null ? (
        <p className="mt-1 text-xs text-gray-400">Loading…</p>
      ) : players.length === 0 ? (
        <p className="mt-1 text-xs text-gray-500">Nobody signed up yet (the host isn’t listed here).</p>
      ) : (
        <ul className="mt-2 divide-y divide-gray-100">
          {players.map(p => (
            <li key={p.member_id} className="flex items-center justify-between gap-2 py-1.5 text-sm">
              <span className="text-gray-800">
                {p.name}
                {p.guests > 0 && <span className="text-gray-500"> +{p.guests} ({p.guest_names.join(', ')})</span>}
                {p.status === 'waitlisted' && <span className="ml-1 text-xs text-amber-700">waitlisted</span>}
                {p.awaiting_confirmation && <span className="ml-1 rounded-full bg-amber-100 px-2 py-0.5 text-xs text-amber-800">Tentative: late booking</span>}
              </span>
              {p.awaiting_confirmation && (
                <span className="ml-auto flex gap-2">
                  <button type="button" disabled={busy} onClick={() => void answer(p, 'confirm')} className="rounded-lg bg-green-900 px-2.5 py-1 text-xs font-semibold text-white">
                    Confirm
                  </button>
                  <button type="button" disabled={busy} onClick={() => void answer(p, 'decline')} className="rounded-lg border border-red-200 px-2.5 py-1 text-xs font-medium text-red-700">
                    Cancel booking
                  </button>
                </span>
              )}
              <button type="button" disabled={busy} onClick={() => void remove(p)} className="text-xs font-medium text-red-700 hover:underline">
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      <div className="mt-3">
        <label htmlFor="event-add-member" className="text-xs font-medium text-gray-600">Add a member</label>
        <input
          id="event-add-member"
          type="search"
          className="mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm focus:border-green-600 focus:outline-none"
          placeholder="Type a name…"
          value={query}
          onChange={e => { setQuery(e.target.value); setPicked('') }}
        />
        {matches.length > 0 && !picked && (
          <ul className="mt-1 max-h-40 overflow-y-auto rounded-xl border border-gray-100 bg-white text-sm">
            {matches.map(m => (
              <li key={m.id}>
                <button type="button" className="w-full px-3 py-1.5 text-left hover:bg-gray-50" onClick={() => { setPicked(m.id); setQuery(m.name) }}>
                  {m.name}
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="mt-2 flex items-center justify-between gap-2">
          <p className="text-[11px] text-gray-400">Added straight in, even if the event is full. They get the usual “You’re in” email and push.</p>
          <button
            type="button"
            disabled={busy || !picked}
            onClick={() => void add()}
            className="shrink-0 rounded-xl bg-green-900 px-3 py-1.5 text-sm font-semibold text-white disabled:opacity-40"
          >
            Add
          </button>
        </div>
      </div>
    </div>
  )
}
