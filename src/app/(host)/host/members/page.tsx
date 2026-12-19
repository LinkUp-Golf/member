'use client'

// Host → Members (Greg, 2026-12-05): who shouldn't see the events this host
// runs, usually competitors. Two ways: industries and jobs to keep out
// (ExclusionsCard, 2026-12-19), which cover whoever matches now or later, and
// one person at a time below. The host's own choice about a person wins. A
// member kept out isn't told, still sees every other event, and keeps any of
// this host's events they're already on. The new-member email opens here with
// ?review=<memberId>, which puts that member at the top.
// Rules: src/lib/hosts/restrictions.ts, exclusions.ts; API: /api/host/restrictions.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { AdminPageHeader } from '@/components/admin/AdminUI'
import { ExclusionsCard } from '@/components/hosts/ExclusionsCard'
import { ContentLoader } from '@/components/ui/Loading'
import { errorMessage } from '@/lib/errors/error-message'
import { exclusionReason, isKeptOut, NO_EXCLUSIONS, type HostChoice, type HostExclusions } from '@/lib/hosts/exclusions'

interface Person {
  id: string
  name: string
  title: string
  company: string
  industry: string
  linkedin: string
  avatar_url: string | null
  community: string | null
  likely: boolean
  choice: HostChoice
}

type Filter = 'all' | 'likely' | 'out' | 'blank'

const FILTERS: { id: Filter; label: string }[] = [
  { id: 'all', label: 'All' },
  { id: 'likely', label: 'Likely competitors' },
  { id: 'out', label: 'Kept out' },
  { id: 'blank', label: 'No job on file' },
]

const linkedinHref = (url: string) => (/^https?:\/\//i.test(url) ? url : `https://${url}`)

export default function HostMembersPage() {
  const [people, setPeople] = useState<Person[] | null>(null)
  const [exclusions, setExclusions] = useState<HostExclusions>(NO_EXCLUSIONS)
  const [suggested, setSuggested] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')
  const [filter, setFilter] = useState<Filter>('all')
  const [busy, setBusy] = useState<string | null>(null)
  const [review, setReview] = useState<string | null>(null)

  useEffect(() => { setReview(new URLSearchParams(window.location.search).get('review')) }, [])

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch('/api/host/restrictions')
      const json = await res.json().catch(() => ({}))
      if (res.ok) {
        setPeople(json.members ?? [])
        setExclusions(json.exclusions ?? NO_EXCLUSIONS)
        setSuggested(json.suggested_words ?? [])
      } else setError(errorMessage(json, 'Could not load members.'))
    } catch {
      setError('Could not load members.')
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const rows = useMemo(
    () => (people ?? []).map(p => {
      const reason = exclusionReason(exclusions, p)
      return { ...p, reason, out: isKeptOut(p.choice, reason) }
    }),
    [people, exclusions],
  )

  const setOut = async (id: string, restricted: boolean) => {
    setBusy(id)
    setError(null)
    try {
      const res = await fetch('/api/host/restrictions', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ member_id: id, restricted }),
      })
      const json = await res.json().catch(() => ({}))
      if (res.ok) setPeople(list => (list ?? []).map(x => (x.id === id ? { ...x, choice: json.choice ?? null } : x)))
      else setError(errorMessage(json, 'Could not save.'))
    } catch {
      setError('Could not save.')
    } finally {
      setBusy(null)
    }
  }

  // "No job on file": nothing an exclusion could match, so the host has to judge.
  const inFilter = (p: (typeof rows)[number], f: Filter) =>
    f === 'all' || (f === 'likely' ? p.likely : f === 'out' ? p.out : !p.title && !p.company && !p.industry)
  const q = search.trim().toLowerCase()
  const found = rows.filter(p => inFilter(p, filter) && (!q || [p.name, p.title, p.company, p.industry].some(t => t.toLowerCase().includes(q))))
  // The member the email asked about goes first.
  const shown = review ? [...found.filter(p => p.id === review), ...found.filter(p => p.id !== review)] : found

  const pill = (active: boolean) =>
    `px-3 py-1.5 text-xs font-medium rounded-full transition-colors ${active ? 'bg-green-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`

  return (
    <div className="mx-auto max-w-4xl p-4 sm:p-8">
      <AdminPageHeader
        title="Members"
        description="Keep anyone you’d rather not play with, such as competitors, out of your events. They won’t see the events you host and aren’t told; they still see every other event. Nobody already signed up is removed."
      />

      {error && (
        <div role="alert" className="mb-4 rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error} <button type="button" className="underline" onClick={() => void load()}>Try again</button>
        </div>
      )}

      {people === null ? (
        !error && <ContentLoader />
      ) : (
        <>
          <ExclusionsCard saved={exclusions} suggested={suggested} people={people} onSaved={setExclusions} />

          <h2 className="font-semibold text-gray-900">One person at a time</h2>
          <p className="mb-3 mt-1 text-sm text-gray-500">Your choice about a person always wins over the jobs and industries above.</p>
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <input
              type="search"
              aria-label="Search members"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search name, title, company"
              className="min-w-[220px] flex-1 rounded-xl border border-gray-200 px-3 py-2 text-sm outline-none focus:border-green-700"
            />
            {FILTERS.map(f => (
              <button key={f.id} type="button" aria-pressed={filter === f.id} className={pill(filter === f.id)} onClick={() => setFilter(f.id)}>
                {f.label} · {rows.filter(p => inFilter(p, f.id)).length}
              </button>
            ))}
          </div>

          <ul className="divide-y divide-gray-100 overflow-hidden rounded-xl border border-gray-100 bg-white">
            {shown.length === 0 && <li className="px-5 py-10 text-center text-sm italic text-gray-400">Nobody here.</li>}
            {shown.map(p => (
              <li key={p.id} className={`flex items-center gap-3 px-4 py-3 ${p.id === review ? 'bg-amber-50' : ''}`}>
                {p.avatar_url ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img src={p.avatar_url} alt="" className="h-10 w-10 flex-shrink-0 rounded-full object-cover" />
                ) : (
                  <div aria-hidden className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-full bg-green-100 text-sm font-semibold text-green-900">
                    {p.name.slice(0, 1).toUpperCase()}
                  </div>
                )}
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-medium text-gray-900">{p.name}</span>
                    {p.out ? (
                      <span className="rounded-full bg-red-50 px-2 py-0.5 text-[11px] font-medium text-red-700">
                        Kept out{p.choice === null ? `: ${p.reason}` : ''}
                      </span>
                    ) : p.choice === 'allowed' ? (
                      <span className="rounded-full bg-green-100 px-2 py-0.5 text-[11px] font-medium text-green-900">Allowed by you</span>
                    ) : p.likely ? (
                      <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">Likely competitor</span>
                    ) : null}
                    {p.community && <span className="text-[11px] text-gray-400">{p.community}</span>}
                  </div>
                  <p className="truncate text-sm text-gray-500">
                    {[p.title, p.company].filter(Boolean).join(' · ') || 'No title or company on file'}
                    {p.linkedin && (
                      <>
                        {' · '}
                        <a href={linkedinHref(p.linkedin)} target="_blank" rel="noopener noreferrer" className="text-green-800 underline">LinkedIn</a>
                      </>
                    )}
                  </p>
                </div>
                <button
                  type="button"
                  disabled={busy !== null}
                  onClick={() => void setOut(p.id, !p.out)}
                  aria-label={`${p.out ? 'Allow' : 'Keep out'} ${p.name}`}
                  className={`min-h-[40px] flex-shrink-0 rounded-full border border-gray-200 px-3 py-1.5 text-xs font-semibold text-gray-700 transition-colors disabled:opacity-40 ${
                    p.out ? 'hover:border-green-700 hover:text-green-900' : 'hover:border-red-300 hover:text-red-700'
                  }`}
                >
                  {p.out ? 'Allow' : 'Keep out'}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
