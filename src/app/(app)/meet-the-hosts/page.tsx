'use client'

// Meet Our Hosts (Greg, 2026-12-21): who hosts LinkUp rounds and where. A table
// on a computer and cards on a phone, sortable by every column, searchable by
// club and town. Tapping a host opens their message and LinkedIn. Hosts write
// it on Your Host Profile (/host/profile); one without a club is still listed.
// API: GET /api/hosts. Rules: src/lib/hosts/profile.ts.

import { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, ExternalLink, X } from 'lucide-react'
import AppShell from '@/components/layout/AppShell'
import Avatar from '@/components/ui/Avatar'
import PopupPortal from '@/components/ui/PopupPortal'
import { ContentLoader } from '@/components/ui/Loading'
import { errorMessage } from '@/lib/errors/error-message'
import { HOST_COLUMNS, searchHosts, sortHosts, type HostColumn, type HostIntroduction } from '@/lib/hosts/profile'

const field = 'w-full rounded-xl border bg-white px-3.5 py-2.5 text-base text-green-900 outline-none focus:border-green-700 border-green-900/15'

function Face({ host, size }: { host: HostIntroduction; size: 'md' | 'xl' }) {
  const [first = '', ...rest] = host.name.split(' ')
  return <Avatar firstName={first} lastName={rest[rest.length - 1] ?? ''} avatarUrl={host.avatar_url} size={size} className="flex-shrink-0" />
}

export default function MeetTheHostsPage() {
  const [hosts, setHosts] = useState<HostIntroduction[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [club, setClub] = useState('')
  const [town, setTown] = useState('')
  const [column, setColumn] = useState<HostColumn>('name')
  const [ascending, setAscending] = useState(true)
  const [open, setOpen] = useState<HostIntroduction | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch('/api/hosts')
      const json = await res.json().catch(() => ({}))
      if (res.ok) setHosts(json.hosts ?? [])
      else setError(errorMessage(json, 'Could not load the hosts.'))
    } catch {
      setError('Could not load the hosts.')
    }
  }, [])
  useEffect(() => { void load() }, [load])

  const shown = useMemo(() => sortHosts(searchHosts(hosts ?? [], { club, town }), column, ascending), [hosts, club, town, column, ascending])
  const sortBy = (key: HostColumn) => {
    setAscending(key === column ? !ascending : true)
    setColumn(key)
  }
  const Arrow = ascending ? ArrowUp : ArrowDown

  return (
    <AppShell title="Meet Our Hosts" description="The members who host rounds at their clubs">
      <div className="mx-auto w-full max-w-6xl px-5 py-4">
        {error && (
          <div role="alert" className="mb-4 rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
            {error} <button type="button" className="underline" onClick={() => void load()}>Try again</button>
          </div>
        )}
        {!hosts && !error && <ContentLoader />}

        {hosts && (
          <>
            <div className="grid grid-cols-2 gap-3 lg:max-w-2xl">
              <label className="block min-w-0 text-sm font-medium text-green-900">
                Club name
                <input type="search" autoComplete="off" className={`${field} mt-1`} value={club} onChange={e => setClub(e.target.value)} />
              </label>
              <label className="block min-w-0 text-sm font-medium text-green-900">
                Town
                <input type="search" autoComplete="off" className={`${field} mt-1`} value={town} onChange={e => setTown(e.target.value)} />
              </label>
            </div>

            <div className="mt-3 flex gap-2 lg:hidden">
              <select aria-label="Sort by" className={`${field} min-w-0 flex-1`} value={column} onChange={e => { setColumn(e.target.value as HostColumn); setAscending(true) }}>
                {HOST_COLUMNS.map(c => <option key={c.key} value={c.key}>Sort by {c.label.toLowerCase()}</option>)}
              </select>
              <button type="button" onClick={() => setAscending(a => !a)} aria-label={ascending ? 'Reverse the order, now ascending' : 'Reverse the order, now descending'} className="focus-ring flex h-[46px] w-[46px] flex-shrink-0 items-center justify-center rounded-xl border border-green-900/15 bg-white text-green-900">
                <Arrow className="h-5 w-5" strokeWidth={2} />
              </button>
            </div>

            <p role="status" className="mt-3 text-sm text-green-900/60">{shown.length} {shown.length === 1 ? 'host' : 'hosts'}</p>

            {shown.length === 0 ? (
              <p className="mt-2 rounded-xl border border-green-900/10 bg-white px-5 py-10 text-center text-sm text-green-900/60">
                {hosts.length === 0 ? 'No hosts yet.' : 'No host matches that club and town.'}
              </p>
            ) : (
              <>
                {/* Phone and tablet */}
                <ul className="mt-2 divide-y divide-green-900/10 overflow-hidden rounded-xl border border-green-900/10 bg-white lg:hidden">
                  {shown.map(h => (
                    <li key={h.id}>
                      <button type="button" onClick={() => setOpen(h)} className="focus-ring flex w-full items-start gap-3.5 px-4 py-4 text-left active:bg-green-50">
                        <Face host={h} size="md" />
                        <span className="min-w-0 flex-1 text-sm text-green-900/80">
                          <span className="block text-base font-semibold text-green-900">{h.name}</span>
                          {h.title && <span className="block">{h.title}</span>}
                          {h.company && <span className="block">{h.company}</span>}
                          {([['Industry', h.industry], ['Club', h.club], ['Town', h.town]] as const).map(([label, value]) => value && (
                            <span key={label} className="mt-1 grid grid-cols-[4.5rem_minmax(0,1fr)]">
                              <span className="text-green-900/60">{label}</span><span>{value}</span>
                            </span>
                          ))}
                        </span>
                      </button>
                    </li>
                  ))}
                </ul>

                {/* Computer */}
                <div className="mt-2 hidden overflow-x-auto rounded-xl border border-green-900/10 bg-white lg:block">
                  <table className="w-full text-left text-sm text-green-900/80">
                    <thead className="bg-green-50">
                      <tr>
                        {HOST_COLUMNS.map(c => (
                          <th key={c.key} scope="col" className="p-0" aria-sort={c.key === column ? (ascending ? 'ascending' : 'descending') : undefined}>
                            <button type="button" onClick={() => sortBy(c.key)} className="focus-ring flex min-h-[44px] w-full items-center gap-1 px-3 font-semibold text-green-900 hover:underline">
                              {c.label}
                              {c.key === column ? <Arrow className="h-3.5 w-3.5" strokeWidth={2.5} /> : <ArrowUp className="h-3.5 w-3.5 opacity-25" strokeWidth={2.5} />}
                            </button>
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-green-900/10">
                      {shown.map(h => (
                        <tr key={h.id} onClick={() => setOpen(h)} className="cursor-pointer hover:bg-green-50">
                          <td className="px-3 py-3"><Face host={h} size="md" /></td>
                          <td className="px-3 py-3">
                            <button type="button" className="focus-ring text-left font-semibold text-green-900" onClick={e => { e.stopPropagation(); setOpen(h) }}>{h.name}</button>
                          </td>
                          {[h.title, h.company, h.industry, h.club, h.town].map((v, i) => <td key={i} className="px-3 py-3">{v}</td>)}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </>
            )}
          </>
        )}
      </div>
      {open && <HostDetail host={open} onClose={() => setOpen(null)} />}
    </AppShell>
  )
}

function HostDetail({ host, onClose }: { host: HostIntroduction; onClose: () => void }) {
  const titleId = useId()
  const close = useRef<HTMLButtonElement>(null)

  // The pop-up takes the focus while it's open and gives it back after.
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null
    const frame = requestAnimationFrame(() => close.current?.focus())
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', onKey)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('keydown', onKey)
      before?.focus?.()
    }
  }, [onClose])

  const facts = ([['Club', host.club], ['Town', host.town], ['Industry', host.industry]] as const).filter(([, v]) => v)
  const firstName = host.name.split(' ')[0]
  return (
    <PopupPortal>
      <div className="popup-layer fixed inset-0 z-50 flex items-end justify-center sm:items-center">
        <button type="button" aria-label="Close" tabIndex={-1} className="absolute inset-0 bg-black/30" onClick={onClose} />
        <div role="dialog" aria-modal="true" aria-labelledby={titleId} className="popup-panel relative w-full max-w-lg rounded-t-2xl bg-white p-5 sm:rounded-2xl sm:p-6" style={{ paddingBottom: 'calc(1.25rem + var(--safe-bottom, 0px))' }}>
          <div className="flex items-start gap-4">
            <Face host={host} size="xl" />
            <div className="min-w-0 flex-1 pt-1">
              <h2 id={titleId} className="text-xl font-semibold text-green-900">{host.name}</h2>
              {host.title && <p className="mt-0.5 text-sm text-green-900/80">{host.title}</p>}
              {host.company && <p className="text-sm text-green-900/80">{host.company}</p>}
            </div>
            <button ref={close} type="button" aria-label="Close" onClick={onClose} className="focus-ring -mr-2 -mt-2 flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-full text-green-900/60 hover:text-green-900">
              <X className="h-5 w-5" strokeWidth={2} />
            </button>
          </div>

          {facts.length > 0 && (
            <dl className="mt-5 grid grid-cols-[auto_minmax(0,1fr)] gap-x-5 gap-y-1.5 border-y border-green-900/10 py-4 text-sm">
              {facts.map(([label, value]) => (
                <div key={label} className="contents">
                  <dt className="text-green-900/60">{label}</dt>
                  <dd className="text-green-900">
                    {value}
                    {label === 'Club' && host.club_website && (
                      <a href={host.club_website} target="_blank" rel="noopener noreferrer" className="block font-medium text-green-700 underline">Club website</a>
                    )}
                  </dd>
                </div>
              ))}
            </dl>
          )}

          {host.message && (
            <>
              <h3 className="mt-5 font-semibold text-green-900">A message from {firstName}</h3>
              <p className="mt-1.5 whitespace-pre-line break-words text-[15px] leading-relaxed text-green-900/90">{host.message}</p>
            </>
          )}

          {host.linkedin && (
            <a href={host.linkedin} target="_blank" rel="noopener noreferrer" className="btn btn-primary mt-6 w-full">
              View LinkedIn profile <ExternalLink className="h-4 w-4" strokeWidth={2} />
            </a>
          )}
        </div>
      </div>
    </PopupPortal>
  )
}
