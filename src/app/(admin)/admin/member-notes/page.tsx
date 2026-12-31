'use client'

// Admin → Member Notes (Greg, 2026-12-31): what hosts wrote about the people
// they played with, and who they said those people should meet, as a list to
// follow up. The owner's alone; other admins don't see the menu entry
// and the API refuses them. Replies that couldn't be sorted come first.

import Link from 'next/link'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { AdminPageHeader } from '@/components/admin/AdminUI'
import { INTRO_STATUS, noteDay, noteSource, type MemberIntroduction, type MemberNote } from '@/components/notes/MemberNotesSection'

interface Reply {
  id: string
  status: 'pending' | 'sorted' | 'review'
  body: string
  unsorted: string[]
  not_there: string[]
  host: string
  venue: string
  date: string
  players: string[]
}

async function send(url: string, method: string, body?: unknown): Promise<void> {
  const res = await fetch(url, {
    method,
    ...(body ? { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}),
  })
  if (!res.ok) {
    const json = await res.json().catch(() => null)
    throw new Error(typeof json?.error === 'string' ? json.error : 'That didn’t work. Please try again.')
  }
}

export default function MemberNotesPage() {
  const [data, setData] = useState<{ notes: MemberNote[]; introductions: MemberIntroduction[]; replies: Reply[] } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [search, setSearch] = useState('')

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/member-notes')
      if (res.status === 404) throw new Error('This page is private.')
      if (!res.ok) throw new Error('The notes couldn’t be loaded.')
      setData(await res.json())
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'The notes couldn’t be loaded.')
    }
  }, [])
  useEffect(() => { void load() }, [load])

  // An email's link names the reply, or the list, to go to: scroll there once
  // it's on the page.
  const [target, setTarget] = useState<string | null>(null)
  const loaded = data !== null
  useEffect(() => {
    if (!loaded) return
    const params = new URLSearchParams(window.location.search)
    const reply = params.get('reply')
    setTarget(reply ? `reply-${reply}` : params.get('show') === 'introductions' ? 'introductions' : null)
  }, [loaded])
  useEffect(() => {
    if (target) document.getElementById(target)?.scrollIntoView({ block: 'start', behavior: 'instant' })
  }, [target])
  const spot = (id: string) => (target === id ? 'ring-2 ring-green-700 ring-offset-4 rounded-xl' : '')

  const act = useCallback(async (url: string, method: string, body?: unknown) => {
    try {
      await send(url, method, body)
      await load()
      return true
    } catch (e) {
      window.alert(e instanceof Error ? e.message : 'That didn’t work. Please try again.')
      return false
    }
  }, [load])

  const notes = useMemo(() => {
    const q = search.trim().toLowerCase()
    return (data?.notes ?? []).filter(n => !q || `${n.person} ${n.body} ${n.author}`.toLowerCase().includes(q))
  }, [data, search])

  const followUps = (data?.introductions ?? []).filter(i => i.status === 'open')
  const settled = (data?.introductions ?? []).filter(i => i.status !== 'open')
  const open = (data?.replies ?? []).filter(r => r.status !== 'sorted')
  const done = (data?.replies ?? []).filter(r => r.status === 'sorted')

  return (
    <div className="p-4 sm:p-8">
      <AdminPageHeader
        title="Member Notes"
        description="What hosts learned about the people they played with. Only you can see this page."
      />
      {error ? (
        <p className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>
      ) : !data ? (
        <p className="text-sm text-gray-400">Loading…</p>
      ) : (
        <div className="space-y-6">
          {open.length > 0 && (
            <section className="rounded-2xl border border-amber-200 bg-white p-5">
              <h2 className="text-sm font-semibold text-gray-800">Needs you</h2>
              <p className="text-xs text-gray-500 mt-1">The app couldn&apos;t tell who these words are about.</p>
              <div className="mt-4 space-y-6">{open.map(r => (
                <div key={r.id} id={`reply-${r.id}`} className={`scroll-mt-6 ${spot(`reply-${r.id}`)}`}><ReplyCard reply={r} act={act} /></div>
              ))}</div>
            </section>
          )}

          <section id="introductions" className={`scroll-mt-6 rounded-2xl border border-gray-100 bg-white p-5 ${target === 'introductions' ? 'ring-2 ring-green-700' : ''}`}>
            <h2 className="text-sm font-semibold text-gray-800">Introductions to follow up{followUps.length > 0 && ` (${followUps.length})`}</h2>
            <p className="text-xs text-gray-500 mt-1">Who hosts said each player should meet. The host was thanked and told it&apos;s up to them.</p>
            {followUps.length === 0 ? (
              <p className="mt-4 text-sm text-gray-400">Nothing open.</p>
            ) : (
              <ul className="mt-2 divide-y divide-gray-100">{followUps.map(i => <IntroductionRow key={i.id} intro={i} act={act} />)}</ul>
            )}
            {settled.length > 0 && (
              <details className="mt-3">
                <summary className="cursor-pointer text-xs text-gray-500">Done and not pursuing ({settled.length})</summary>
                <ul className="mt-1 divide-y divide-gray-100">{settled.map(i => <IntroductionRow key={i.id} intro={i} act={act} />)}</ul>
              </details>
            )}
          </section>

          <section className="rounded-2xl border border-gray-100 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-sm font-semibold text-gray-800">Notes</h2>
              <input
                type="search"
                value={search}
                onChange={e => setSearch(e.target.value)}
                placeholder="Search names and notes"
                aria-label="Search names and notes"
                className="w-full sm:w-64 rounded-xl border border-gray-200 px-3 py-2 text-base sm:text-sm"
              />
            </div>
            {notes.length === 0 ? (
              <p className="mt-4 text-sm text-gray-400">{search ? 'Nothing matches.' : 'No notes yet. Hosts are emailed the evening of each round.'}</p>
            ) : (
              <ul className="mt-2 divide-y divide-gray-100">
                {notes.map(n => (
                  <li key={n.id} className="py-3">
                    <div className="flex items-start justify-between gap-3">
                      <div>
                        {n.member_id
                          ? <Link href={`/members/${n.member_id}`} className="text-sm font-semibold text-gray-900 underline">{n.person}</Link>
                          : <span className="text-sm font-semibold text-gray-900">{n.person} <span className="font-normal text-gray-400">(guest)</span></span>}
                        <p className="text-xs text-gray-500">{noteSource(n)}</p>
                      </div>
                      <button
                        type="button"
                        className="text-xs text-red-700 underline"
                        onClick={() => { if (window.confirm(`Delete this note about ${n.person}? This can't be undone.`)) void act(`/api/admin/member-notes/${n.id}`, 'DELETE') }}
                      >
                        Delete
                      </button>
                    </div>
                    <p className="mt-1 text-sm text-gray-800 whitespace-pre-line">{n.body}</p>
                  </li>
                ))}
              </ul>
            )}
          </section>

          {done.length > 0 && (
            <section className="rounded-2xl border border-gray-100 bg-white p-5">
              <h2 className="text-sm font-semibold text-gray-800">Replies as the hosts wrote them</h2>
              <div className="mt-3 space-y-3">
                {done.map(r => (
                  <details
                    key={r.id}
                    id={`reply-${r.id}`}
                    open={target === `reply-${r.id}` || undefined}
                    className={`scroll-mt-6 rounded-xl border border-gray-100 px-4 py-3 ${spot(`reply-${r.id}`)}`}
                  >
                    <summary className="cursor-pointer text-sm text-gray-800">{noteDay(r.date)} · {r.venue} · {r.host}</summary>
                    <div className="mt-3"><ReplyCard reply={r} act={act} /></div>
                  </details>
                ))}
              </div>
            </section>
          )}
        </div>
      )}
    </div>
  )
}

type Act = (url: string, method: string, body?: unknown) => Promise<boolean>

function IntroductionRow({ intro, act }: { intro: MemberIntroduction; act: Act }) {
  const url = `/api/admin/member-notes/introductions/${intro.id}`
  const lead = intro.kind === 'host_lead' ? 'Possible host' : intro.kind === 'member_lead' ? 'Possible member' : null
  const name = intro.member_id
    ? <Link href={`/members/${intro.member_id}`} className="underline">{intro.person}</Link>
    : intro.person
  return (
    <li className="py-3">
      <p className="text-sm font-semibold text-gray-900">
        {lead ? <>{intro.who || 'Somebody'} <span className="ml-1 rounded-full bg-amber-50 px-2 py-0.5 text-xs text-amber-800">{lead}</span></>
          : intro.who ? <>{name} and {intro.who}</> : <>For {name}</>}
      </p>
      <p className="mt-1 text-sm text-gray-800 whitespace-pre-line">{intro.body}</p>
      <p className="mt-0.5 text-xs text-gray-500">
        {lead && <>Written about {name} · </>}{noteSource(intro)}{intro.status !== 'open' && ` · ${INTRO_STATUS[intro.status]}`}
      </p>
      <div className="mt-2 flex flex-wrap items-center gap-3">
        {intro.status === 'open' ? (
          <>
            <button type="button" className="rounded-xl bg-green-900 px-3 py-1.5 text-xs font-semibold text-white" onClick={() => void act(url, 'PATCH', { status: 'done' })}>Done</button>
            <button type="button" className="rounded-xl border border-gray-200 px-3 py-1.5 text-xs" onClick={() => void act(url, 'PATCH', { status: 'dropped' })}>Not pursuing</button>
          </>
        ) : (
          <button type="button" className="rounded-xl border border-gray-200 px-3 py-1.5 text-xs" onClick={() => void act(url, 'PATCH', { status: 'open' })}>Open again</button>
        )}
        <button
          type="button"
          className="text-xs text-red-700 underline"
          onClick={() => { if (window.confirm("Delete this introduction? This can't be undone.")) void act(url, 'DELETE') }}
        >
          Delete
        </button>
      </div>
    </li>
  )
}

function ReplyCard({ reply, act }: { reply: Reply; act: Act }) {
  const [player, setPlayer] = useState('')
  const [kind, setKind] = useState('')
  const [text, setText] = useState(reply.unsorted.join('\n\n'))
  const [busy, setBusy] = useState(false)
  const url = `/api/admin/member-notes/replies/${reply.id}`
  const run = async (fn: () => Promise<boolean>) => {
    setBusy(true)
    const ok = await fn()
    setBusy(false)
    return ok
  }

  return (
    <div>
      {reply.status !== 'sorted' && <p className="text-sm font-medium text-gray-900">{noteDay(reply.date)} · {reply.venue} · {reply.host}</p>}
      {reply.status === 'pending' && <p className="text-xs text-gray-500 mt-1">Still being sorted. The app tries again every 15 minutes.</p>}
      {reply.not_there.length > 0 && <p className="text-xs text-amber-800 mt-1">Didn&apos;t play, says the host: {reply.not_there.join(', ')}</p>}
      <p className="mt-2 max-h-60 overflow-y-auto rounded-xl bg-gray-50 p-3 text-sm text-gray-700 whitespace-pre-line break-words">{reply.body}</p>
      {reply.status !== 'pending' && (
        <div className="mt-3 space-y-2">
          <select
            value={player}
            onChange={e => setPlayer(e.target.value)}
            aria-label="Who the note is about"
            className="w-full sm:w-72 rounded-xl border border-gray-200 px-3 py-2 text-base sm:text-sm"
          >
            <option value="">Who is it about?</option>
            {reply.players.map((name, i) => <option key={i} value={i}>{name}</option>)}
          </select>
          <select
            value={kind}
            onChange={e => setKind(e.target.value)}
            aria-label="What kind of note"
            className="w-full sm:w-72 sm:ml-2 rounded-xl border border-gray-200 px-3 py-2 text-base sm:text-sm"
          >
            <option value="">A note about them</option>
            <option value="introduction">Somebody they should meet</option>
            <option value="host_lead">A possible host</option>
            <option value="member_lead">A possible member</option>
          </select>
          <textarea
            value={text}
            onChange={e => setText(e.target.value)}
            rows={3}
            aria-label="Note"
            placeholder="Copy the host's words here"
            className="w-full rounded-xl border border-gray-200 px-3 py-2 text-base sm:text-sm"
          />
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              disabled={busy || player === '' || !text.trim()}
              className="rounded-xl bg-green-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-40"
              onClick={() => void run(async () => {
                const ok = await act('/api/admin/member-notes', 'POST', { reply_id: reply.id, player: Number(player), body: text, ...(kind ? { kind } : {}) })
                if (ok) { setPlayer(''); setText('') }
                return ok
              })}
            >
              Save
            </button>
            {reply.status === 'review' && (
              <button type="button" disabled={busy} className="rounded-xl border border-gray-200 px-4 py-2 text-sm" onClick={() => void run(() => act(url, 'PATCH'))}>
                Done with this reply
              </button>
            )}
            <button
              type="button"
              disabled={busy}
              className="text-xs text-red-700 underline"
              onClick={() => { if (window.confirm("Delete the host's original reply? Notes already saved from it stay. This can't be undone.")) void run(() => act(url, 'DELETE')) }}
            >
              Delete original
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
