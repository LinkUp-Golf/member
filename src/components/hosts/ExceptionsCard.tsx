'use client'

// Exceptions to a host's exclusions, by member name (Your Host Profile, Greg,
// 2026-12-22). The same choice as Allow on Host → Members. Only someone the
// exclusions match can be an exception; anyone else already sees the events,
// and the list says so. Each change saves as it's made.

import { useState } from 'react'
import { errorMessage } from '@/lib/errors/error-message'
import { exclusionReason, type ExclusionSubject, type HostChoice, type HostExclusions } from '@/lib/hosts/exclusions'

type Person = ExclusionSubject & { id: string; name: string; choice: HostChoice }
const SHOWN = 8

export function ExceptionsCard({ exclusions, people, onChoice }: {
  exclusions: HostExclusions
  people: Person[]
  onChoice: (memberId: string, choice: HostChoice) => void
}) {
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  const exceptions = people.filter(p => p.choice === 'allowed')
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean)
  const found = words.length ? people.filter(p => p.choice !== 'allowed' && words.every(w => p.name.toLowerCase().includes(w))) : []
  const job = (p: Person) => [p.title, p.company].filter(Boolean).join(', ')

  const choose = async (id: string, restricted: false | null) => {
    setBusy(id)
    setError(null)
    try {
      const res = await fetch('/api/host/restrictions', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ member_id: id, restricted }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setError(errorMessage(json, 'Could not save.')); return }
      onChoice(id, json.choice ?? null)
      if (restricted === false) setSearch('')
    } catch {
      setError('Could not save.')
    } finally {
      setBusy(null)
    }
  }

  return (
    <section aria-labelledby="exceptions-title" className="rounded-xl border border-gray-100 bg-white p-4 sm:p-5">
      <h2 id="exceptions-title" className="font-semibold text-gray-900">Exceptions to exclusions</h2>
      <p className="mt-1 text-sm text-gray-500">Members who can see and join your events even though your exclusions match them.</p>

      {exceptions.length > 0 && (
        <ul className="mt-3 divide-y divide-gray-100">
          {exceptions.map(p => (
            <li key={p.id} className="flex items-center justify-between gap-3 py-2">
              <span className="min-w-0 text-sm text-gray-900">{p.name}{job(p) && <span className="text-gray-500"> ({job(p)})</span>}</span>
              <button type="button" disabled={busy !== null} aria-label={`Remove ${p.name}`} onClick={() => void choose(p.id, null)} className="min-h-[44px] flex-shrink-0 px-2 text-sm font-medium text-gray-600 underline disabled:opacity-40">
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      <label htmlFor="exception-search" className="mt-4 block text-sm font-medium text-gray-700">Add a member</label>
      <input
        id="exception-search"
        type="search"
        autoComplete="off"
        value={search}
        onChange={e => setSearch(e.target.value)}
        placeholder="Type a member’s name"
        className="mt-1.5 w-full rounded-xl border border-gray-200 px-3 py-2.5 text-base outline-none focus:border-green-700"
      />
      {words.length > 0 && (
        <ul className="mt-2 divide-y divide-gray-100 rounded-xl border border-gray-100" aria-live="polite">
          {found.length === 0 && <li className="px-3 py-3 text-sm text-gray-500">No other member has that name.</li>}
          {found.slice(0, SHOWN).map(p => {
            const out = p.choice === 'restricted' || exclusionReason(exclusions, p) !== null
            return (
              <li key={p.id} className="flex items-center justify-between gap-3 px-3 py-2">
                <span className="min-w-0 text-sm text-gray-900">{p.name}{job(p) && <span className="text-gray-500"> ({job(p)})</span>}</span>
                {out ? (
                  <button type="button" disabled={busy !== null} aria-label={`Let in ${p.name}`} onClick={() => void choose(p.id, false)} className="min-h-[44px] flex-shrink-0 rounded-xl border border-gray-200 px-4 text-sm font-semibold text-gray-700 hover:border-green-700 disabled:opacity-40">
                    Let in
                  </button>
                ) : (
                  <span className="flex-shrink-0 py-2 text-xs text-gray-500">Not excluded</span>
                )}
              </li>
            )
          })}
          {found.length > SHOWN && <li className="px-3 py-3 text-sm text-gray-500">Keep typing to see fewer.</li>}
        </ul>
      )}
      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
    </section>
  )
}
