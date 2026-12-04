'use client'

// Admin → Curated Introductions, one candidate opened: both members' own
// words side by side, and the AI's view of the pair on Ask AI (kept until
// either changes their words). Admins only; members never see either.
// Data: GET/POST /api/admin/matching/[memberId]/pair/[otherId].

import { useCallback, useEffect, useState } from 'react'
import { Sparkles } from 'lucide-react'
import { Spinner } from '@/components/ui/Loading'
import { cn } from '@/lib/utils'
import { ANSWER_PROMPTS, type Answers } from '@/lib/matching/reading/rules'
import type { PairView, Verdict } from '@/lib/matching/reading/pair'

interface Side { id: string; firstName: string; source: 'answers' | 'profile'; answers: Answers }
interface Kept { view: PairView; askedAt: string; current: boolean }

const SHORT: Record<keyof Answers, string> = {
  about_person: 'As a person',
  about_business: 'In business',
  about_golfer: 'As a golfer',
  want_person: 'Would enjoy four hours with',
  want_business: 'Wants to meet in business',
  want_golfer: 'Wants to play with',
}

const VERDICT: Record<Verdict, { label: string; className: string }> = {
  introduce: { label: 'Introduce', className: 'bg-green-100 text-green-800' },
  maybe:     { label: 'Maybe',     className: 'bg-yellow-100 text-yellow-800' },
  skip:      { label: 'Skip',      className: 'bg-red-100 text-red-700' },
}

/** The AI writes "Member A" and "Member B"; the admin reads names. */
const named = (text: string, a: string, b: string) =>
  text.replace(/\bMember A\b/g, a).replace(/\bMember B\b/g, b)

export default function PairCompare({ memberId, otherId }: { memberId: string; otherId: string }) {
  const [sides, setSides] = useState<[Side, Side] | null>(null)
  const [kept, setKept] = useState<Kept | null>(null)
  const [aiEnabled, setAiEnabled] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [asking, setAsking] = useState(false)
  const [askError, setAskError] = useState<string | null>(null)

  const url = `/api/admin/matching/${memberId}/pair/${otherId}`

  const load = useCallback(async () => {
    setError(null)
    const res = await fetch(url).catch(() => null)
    const json = await res?.json().catch(() => null)
    if (!res?.ok || !json?.sides) {
      setError(json?.error ?? 'Could not load these two members.')
      return
    }
    setSides(json.sides)
    setKept(json.kept ?? null)
    setAiEnabled(json.aiEnabled !== false)
  }, [url])

  useEffect(() => { load() }, [load])

  async function ask() {
    setAsking(true)
    setAskError(null)
    const res = await fetch(url, { method: 'POST' }).catch(() => null)
    const json = await res?.json().catch(() => null)
    setAsking(false)
    if (res?.ok && json?.kept) setKept(json.kept)
    else setAskError(json?.error ?? "The AI couldn't answer just now. Please try again.")
  }

  if (error) {
    return (
      <div className="text-center py-4">
        <p className="text-xs text-red-500">{error}</p>
        <button type="button" onClick={load} className="btn btn-outline btn-sm mt-2">Try again</button>
      </div>
    )
  }
  if (!sides) return <div className="py-4 flex justify-center"><Spinner className="w-4 h-4 text-gray-400" /></div>

  const [a, b] = sides
  const view = kept?.view

  return (
    <div className="space-y-4">
      {/* Side by side on a wide screen; stacked (each person's six together) below that, where two columns are too narrow to read. */}
      <div className="grid gap-4 xl:grid-cols-2">
        {sides.map(s => (
          <div key={s.id} className="rounded-lg bg-gray-50 px-3 py-3 space-y-2.5 min-w-0">
            <p className="text-sm font-semibold text-gray-900">
              {s.firstName}
              {s.source === 'profile' && (
                <span className="ml-2 text-[11px] font-normal text-yellow-700">No written answers yet: profile summaries</span>
              )}
            </p>
            {ANSWER_PROMPTS.map(p => (
              <div key={p.key}>
                <p className="text-[11px] uppercase tracking-wide text-gray-400">{SHORT[p.key]}</p>
                <p className={cn('text-sm whitespace-pre-line break-words', s.answers[p.key] ? 'text-gray-700' : 'text-gray-300 italic')}>
                  {s.answers[p.key] || 'Blank'}
                </p>
              </div>
            ))}
          </div>
        ))}
      </div>

      <div className="rounded-lg border border-gray-100 px-3 py-3 space-y-2" aria-live="polite">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm font-semibold text-gray-800 flex items-center gap-1.5">
            <Sparkles className="w-4 h-4 text-gold" aria-hidden /> AI&apos;s view
            {view && (
              <span className={cn('text-xs font-medium px-2 py-0.5 rounded-full', VERDICT[view.verdict].className)}>
                {VERDICT[view.verdict].label}
              </span>
            )}
          </p>
          <button
            type="button"
            onClick={ask}
            disabled={asking || !aiEnabled}
            className="btn btn-outline btn-sm disabled:opacity-50"
          >
            {asking ? <Spinner className="w-4 h-4" /> : view ? 'Ask again' : 'Ask AI'}
          </button>
        </div>

        {asking ? (
          <p className="text-xs text-gray-500">Asking. This takes about half a minute.</p>
        ) : view ? (
          <div className="space-y-2 text-sm text-gray-700">
            {kept && !kept.current && (
              <p className="text-xs text-yellow-700">One of them has changed their words since this was asked. Ask again for a fresh view.</p>
            )}
            {view.note_for_admin && <p className="font-medium text-gray-800">{named(view.note_for_admin, a.firstName, b.firstName)}</p>}
            {view.business && <p><span className="text-xs text-gray-400">Business</span><br />{named(view.business, a.firstName, b.firstName)}</p>}
            {view.golf && <p><span className="text-xs text-gray-400">Golf</span><br />{named(view.golf, a.firstName, b.firstName)}</p>}
            {view.conflicts.length > 0 && (
              <div>
                <span className="text-xs text-gray-400">Possible clashes</span>
                <ul className="list-disc pl-5 space-y-0.5">
                  {view.conflicts.map((c, i) => <li key={i}>{named(c, a.firstName, b.firstName)}</li>)}
                </ul>
              </div>
            )}
            <p className="text-[11px] text-gray-400">
              Asked {kept && new Date(kept.askedAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}. Advice only; you decide. Members never see it.
            </p>
          </div>
        ) : (
          <p className="text-xs text-gray-500">
            {aiEnabled
              ? 'Ask the AI whether these two would get on, in business and on the course. About 5 cents; the answer is kept.'
              : 'Ask AI is off: no Anthropic key is set.'}
          </p>
        )}
        {askError && <p className="text-xs text-red-500">{askError}</p>}
      </div>
    </div>
  )
}
