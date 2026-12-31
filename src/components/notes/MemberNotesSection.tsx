'use client'

// What hosts wrote about a member, on their profile. Drawn for the owner only,
// and the server refuses everyone else (withOwnerAuth).

import { useEffect, useState } from 'react'
import { useProfile } from '@/hooks/useProfile'
import { isOwnerEmail } from '@/lib/auth/owner'

export interface MemberNote {
  id: string
  member_id: string | null
  person: string
  author: string
  venue: string
  date: string
  body: string
}

export interface MemberIntroduction extends MemberNote {
  who: string
  kind: 'introduction' | 'host_lead' | 'member_lead'
  status: 'open' | 'done' | 'dropped'
}

export const INTRO_STATUS = { open: 'Open', done: 'Done', dropped: 'Not pursuing' } as const

export function noteSource(n: MemberNote): string {
  return [noteDay(n.date), n.venue, n.author && `from ${n.author}`].filter(Boolean).join(' · ')
}

export function noteDay(date: string): string {
  return new Date(`${date}T00:00:00`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

export default function MemberNotesSection({ memberId }: { memberId: string }) {
  const { profile } = useProfile()
  const isOwner = isOwnerEmail(profile?.email)
  const [notes, setNotes] = useState<MemberNote[] | null>(null)
  const [introductions, setIntroductions] = useState<MemberIntroduction[]>([])
  const [failed, setFailed] = useState(false)

  useEffect(() => {
    if (!isOwner) return
    let live = true
    setNotes(null)
    setFailed(false)
    fetch(`/api/admin/member-notes?member=${memberId}`)
      .then(r => (r.ok ? r.json() : Promise.reject(new Error())))
      .then(j => { if (live) { setNotes(j.notes); setIntroductions(j.introductions) } })
      .catch(() => { if (live) setFailed(true) })
    return () => { live = false }
  }, [isOwner, memberId])

  if (!isOwner) return null
  return (
    <div className="px-5 py-4 border-b border-green-900/08">
      <p className="text-xs uppercase tracking-widest text-green-900/40 mb-1">Notes from hosts</p>
      <p className="text-xs text-green-900/50 mb-3">Only you can see this.</p>
      {failed ? (
        <p className="text-sm text-red-700">The notes couldn&apos;t be loaded.</p>
      ) : !notes ? (
        <p className="text-sm text-green-900/40">Loading…</p>
      ) : notes.length === 0 ? (
        <p className="text-sm text-green-900/40">No notes yet.</p>
      ) : (
        <ul className="space-y-3">
          {notes.map(n => (
            <li key={n.id}>
              <p className="text-xs text-green-900/50">{noteSource(n)}</p>
              <p className="text-sm text-green-900 leading-relaxed whitespace-pre-line mt-0.5">{n.body}</p>
            </li>
          ))}
        </ul>
      )}
      {introductions.length > 0 && (
        <>
          <p className="text-xs uppercase tracking-widest text-green-900/40 mt-5 mb-2">Introductions suggested</p>
          <ul className="space-y-3">
            {introductions.map(i => (
              <li key={i.id}>
                <p className="text-xs text-green-900/50">{noteSource(i)} · {INTRO_STATUS[i.status]}</p>
                <p className="text-sm text-green-900 leading-relaxed whitespace-pre-line mt-0.5">{i.body}</p>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  )
}
