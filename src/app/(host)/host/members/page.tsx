'use client'

// Host → Members (Greg, 2026-12-05): the host decides, member by member, who
// shouldn't see the events they host — usually competitors. Likely ones (same
// industry, or a title in the same line of work) come first. A restricted
// member isn't told, still sees every other event, and keeps any of this
// host's events they're already on. The new-member email opens here with
// ?review=<memberId>, which puts that member at the top.
// Rules: src/lib/hosts/restrictions.ts; API: /api/host/restrictions.

import { useCallback, useEffect, useMemo, useState } from 'react'
import { AdminPageHeader } from '@/components/admin/AdminUI'
import { ContentLoader } from '@/components/ui/Loading'
import { errorMessage } from '@/lib/errors/error-message'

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
  restricted: boolean
}

type Filter = 'all' | 'likely' | 'restricted'

const linkedinHref = (url: string) => (/^https?:\/\//i.test(url) ? url : `https://${url}`)

export default function HostMembersPage() {
  const [people, setPeople] = useState<Person[] | null>(null)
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
      if (res.ok) setPeople(json.members ?? [])
      else setError(errorMessage(json, 'Could not load members.'))
    } catch {
      setError('Could not load members.')
    }
  }, [])

  useEffect(() => { void load() }, [load])

  const toggle = async (p: Person) => {
    setBusy(p.id)
    try {
      const res = await fetch('/api/host/restrictions', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ member_id: p.id, restricted: !p.restricted }),
      })
      const json = await res.json().catch(() => ({}))
      if (res.ok) setPeople(list => (list ?? []).map(x => (x.id === p.id ? { ...x, restricted: !p.restricted } : x)))
      else setError(errorMessage(json, 'Could not save.'))
    } catch {
      setError('Could not save.')
    } finally {
      setBusy(null)
    }
  }

  const shown = useMemo(() => {
    const q = search.trim().toLowerCase()
    const list = (people ?? []).filter(p =>
      (filter === 'all' || (filter === 'likely' ? p.likely : p.restricted))
      && (!q || [p.name, p.title, p.company, p.industry].some(s => s.toLowerCase().includes(q))))
    // The member the email asked about goes first.
    return review ? [...list.filter(p => p.id === review), ...list.filter(p => p.id !== review)] : list
  }, [people, search, filter, review])

  const count = (f: Filter) => (people ?? []).filter(p => (f === 'all' ? true : f === 'likely' ? p.likely : p.restricted)).length
  const pill = (active: boolean) =>
    `px-3 py-1.5 text-xs font-medium rounded-full transition-colors ${active ? 'bg-green-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200'}`

  return (
    <div className="mx-auto max-w-4xl p-4 sm:p-8">
      <AdminPageHeader
        title="Members"
        description="Restrict anyone you’d rather not have at your events, such as competitors. They won’t see the events you host and aren’t told; they still see every other event. Nobody already signed up is removed."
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
          <div className="mb-4 flex flex-wrap items-center gap-2">
            <input
              type="search"
              aria-label="Search members"
              value={search}
              onChange={e => setSearch(e.target.value)}
              placeholder="Search name, title, company"
              className="min-w-[220px] flex-1 rounded-xl border border-gray-200 px-3 py-2 text-sm outline-none focus:border-green-700"
            />
            <button type="button" className={pill(filter === 'all')} onClick={() => setFilter('all')}>All · {count('all')}</button>
            <button type="button" className={pill(filter === 'likely')} onClick={() => setFilter('likely')}>Likely competitors · {count('likely')}</button>
            <button type="button" className={pill(filter === 'restricted')} onClick={() => setFilter('restricted')}>Restricted · {count('restricted')}</button>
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
                    {p.likely && <span className="rounded-full bg-amber-100 px-2 py-0.5 text-[11px] font-medium text-amber-800">Likely competitor</span>}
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
                  disabled={busy === p.id}
                  onClick={() => void toggle(p)}
                  aria-pressed={p.restricted}
                  className={`flex-shrink-0 rounded-full px-3 py-1.5 text-xs font-semibold transition-colors disabled:opacity-40 ${
                    p.restricted ? 'bg-red-600 text-white hover:bg-red-700' : 'border border-gray-200 text-gray-700 hover:border-red-300 hover:text-red-700'
                  }`}
                >
                  {p.restricted ? 'Restricted' : 'Restrict'}
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
