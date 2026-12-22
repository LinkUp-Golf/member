'use client'

// The industries and jobs a host keeps out of their events, at the top of
// Host → Members (Greg, 2026-12-19), and on Your Host Profile (2026-12-22). Nothing changes until Save: the card
// lists who the choices would keep out first, because job titles are typed
// freely and one word can catch more people than the host meant.
// Rule: src/lib/hosts/exclusions.ts, the same one the server applies.

import { useState } from 'react'
import { errorMessage } from '@/lib/errors/error-message'
import {
  EXCLUDABLE_INDUSTRIES, MAX_EXCLUSION_WORD_LENGTH, exclusionReason, isKeptOut, parseExclusions, tidyExclusionWord,
  type ExclusionSubject, type HostChoice, type HostExclusions,
} from '@/lib/hosts/exclusions'

type Person = ExclusionSubject & { id: string; name: string; choice: HostChoice }

const key = (e: HostExclusions) => JSON.stringify([[...e.industries].sort(), [...e.words].sort()])

export function ExclusionsCard({
  saved, suggested, people, onSaved,
  title = 'Who to keep out of your events',
  intro = 'Everyone who matches is kept out, including people who join LinkUp later.',
  letInHint = 'Someone you’d like to let in? Save, then tap Allow beside their name in the list below.',
}: {
  saved: HostExclusions
  suggested: string[]
  people: Person[]
  onSaved: (value: HostExclusions) => void
  /** Wording for where it's shown: Host → Members (the defaults) or Your Host Profile. */
  title?: string
  intro?: string
  letInHint?: string
}) {
  const [draft, setDraft] = useState(saved)
  const [typed, setTyped] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [justSaved, setJustSaved] = useState(false)

  // A job typed but not added yet counts, so Save never drops it silently.
  const pending = tidyExclusionWord(typed)
  const has = (word: string) => draft.words.some(w => w.toLowerCase() === word.toLowerCase())
  const value: HostExclusions = pending && !has(pending) ? { ...draft, words: [...draft.words, pending] } : draft
  const changed = key(value) !== key(saved)
  const keptOut = people.filter(p => p.choice !== 'restricted' && isKeptOut(p.choice, exclusionReason(value, p)))

  const edit = (next: HostExclusions) => { setDraft(next); setJustSaved(false); setError(null) }
  const toggleIndustry = (i: string) =>
    edit({ ...draft, industries: draft.industries.includes(i) ? draft.industries.filter(x => x !== i) : [...draft.industries, i] })
  const addTyped = () => {
    if (!pending) { setError('Type a job, such as wealth manager'); return }
    edit(value)
    setTyped('')
  }

  const save = async () => {
    const parsed = parseExclusions(value)
    if (!parsed.ok) { setError(parsed.error); return }
    setSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/host/restrictions', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ exclusions: parsed.value }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setError(errorMessage(json, 'Could not save.')); return }
      setDraft(parsed.value)
      setTyped('')
      setJustSaved(true)
      onSaved(parsed.value)
    } catch {
      setError('Could not save.')
    } finally {
      setSaving(false)
    }
  }

  const unused = suggested.filter(s => !has(s))

  return (
    <section aria-labelledby="exclusions-title" className="mb-8 rounded-xl border border-gray-100 bg-white p-4 sm:p-5">
      <h2 id="exclusions-title" className="font-semibold text-gray-900">{title}</h2>
      <p className="mt-1 text-sm text-gray-500">{intro}</p>

      <h3 className="mt-4 text-sm font-medium text-gray-900">Jobs</h3>
      <p className="text-sm text-gray-500">We look for these words in each member’s job title and company. One word, such as “wealth”, finds more people than two.</p>
      {draft.words.length > 0 && (
        <ul className="mt-2 flex flex-wrap gap-2">
          {draft.words.map(w => (
            <li key={w}>
              <button
                type="button"
                aria-label={`Remove ${w}`}
                disabled={saving}
                onClick={() => edit({ ...draft, words: draft.words.filter(x => x !== w) })}
                className="min-h-[40px] rounded-full bg-green-900 px-4 py-1.5 text-sm font-medium text-white"
              >
                {w} <span aria-hidden className="ml-1">×</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <form className="mt-2 flex gap-2" onSubmit={e => { e.preventDefault(); addTyped() }}>
        <input
          aria-label="Job to keep out"
          value={typed}
          disabled={saving}
          maxLength={MAX_EXCLUSION_WORD_LENGTH}
          onChange={e => { setTyped(e.target.value); setJustSaved(false); setError(null) }}
          placeholder="Such as wealth"
          className="min-w-0 flex-1 rounded-xl border border-gray-200 px-3 py-2 text-base outline-none focus:border-green-700"
        />
        <button type="submit" disabled={saving} className="min-h-[44px] rounded-xl border border-gray-200 px-4 text-sm font-semibold text-gray-700 hover:border-green-700">Add</button>
      </form>
      {unused.length > 0 && (
        <div className="mt-2 flex flex-wrap items-center gap-2 text-sm text-gray-500">
          From your own job title:
          {unused.map(s => (
            <button
              key={s}
              type="button"
              disabled={saving}
              onClick={() => edit({ ...draft, words: [...draft.words, s] })}
              className="min-h-[40px] rounded-full border border-dashed border-gray-300 px-3 text-sm text-gray-700 hover:border-green-700"
            >
              + {s}
            </button>
          ))}
        </div>
      )}

      <h3 className="mt-5 text-sm font-medium text-gray-900">Whole industries</h3>
      <p className="text-sm text-gray-500">Tap any you want to keep out completely.</p>
      <div className="mt-2 flex flex-wrap gap-2">
        {EXCLUDABLE_INDUSTRIES.map(i => {
          const on = draft.industries.includes(i)
          return (
            <button
              key={i}
              type="button"
              aria-pressed={on}
              disabled={saving}
              onClick={() => toggleIndustry(i)}
              className={`min-h-[40px] rounded-full border px-3 py-1.5 text-sm ${on ? 'border-green-900 bg-green-900 font-medium text-white' : 'border-gray-200 text-gray-700 hover:border-green-700'}`}
            >
              {i}
            </button>
          )
        })}
      </div>

      <div className="mt-5 rounded-xl bg-gray-50 px-4 py-3 text-sm text-gray-700" aria-live="polite">
        {value.words.length + value.industries.length === 0 ? (
          'Nothing chosen, so nobody is kept out this way.'
        ) : keptOut.length === 0 ? (
          'Nobody on LinkUp matches today. Anyone who joins later and matches will be kept out.'
        ) : (
          <>
            <p className="font-medium">
              {changed ? 'This will keep out' : 'This keeps out'} {keptOut.length} {keptOut.length === 1 ? 'member' : 'members'}:
            </p>
            <ul className="mt-1 max-h-48 space-y-0.5 overflow-y-auto">
              {keptOut.map(p => {
                const job = [p.title, p.company].filter(Boolean).join(', ')
                return <li key={p.id}>{p.name}{job && <span className="text-gray-500"> ({job})</span>}</li>
              })}
            </ul>
            <p className="mt-2 text-gray-500">{letInHint}</p>
          </>
        )}
      </div>

      {error && <p role="alert" className="mt-3 text-sm text-red-700">{error}</p>}
      <div className="mt-4 flex items-center gap-3">
        <button
          type="button"
          disabled={!changed || saving}
          onClick={() => void save()}
          className="min-h-[44px] rounded-xl bg-green-900 px-6 text-sm font-semibold text-white disabled:opacity-40"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
        {changed ? <span className="text-sm text-gray-500">Not saved yet.</span>
          : justSaved ? <span role="status" className="text-sm text-green-800">Saved.</span> : null}
      </div>
    </section>
  )
}
