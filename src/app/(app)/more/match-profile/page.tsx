'use client'

// Curated Introductions — optional. One switch, and below it, while it's on,
// the five written answers (WrittenAnswersForm) or, once they're saved, what
// the AI understood from them ("Here's what we understood"), with a way back
// to the answers to correct it. Phase 3: docs/curated-introductions/phase-3-plan.md.
//
// Saving is quick; the reading takes half a minute or so and is asked for
// separately (POST /api/match-survey/reading). Opening the page with a
// reading still pending or failed asks again, so a failure mends itself.
//
// A member who has turned it on before switches it off and on in place
// (PATCH): off takes them out of introductions both ways and keeps answers.

import Link from 'next/link'
import { useCallback, useEffect, useRef, useState } from 'react'
import AppShell from '@/components/layout/AppShell'
import { ContentLoader, Spinner } from '@/components/ui/Loading'
import WrittenAnswersForm from '@/components/matching/WrittenAnswersForm'
import RecommendedPartners from '@/components/matching/RecommendedPartners'
import type { Answers } from '@/lib/matching/reading/rules'
import type { SummarySection } from '@/lib/matching/reading/summary'

type ReadingStatus = 'none' | 'pending' | 'failed' | 'read'

interface SurveyState {
  eligible: boolean
  completed: boolean
  enabled: boolean
  answers: Answers
  saved: boolean
  reading: { status: ReadingStatus; summary: SummarySection[] | null }
  missingPrivate: string[]
}

export default function CuratedIntroductionsPage() {
  const [state, setState] = useState<SurveyState | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  // On screen. For a member who hasn't turned it on before, it only opens the form.
  const [on, setOn] = useState(false)
  const [switching, setSwitching] = useState(false)
  const [switchError, setSwitchError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [reading, setReading] = useState(false)
  const asked = useRef(false)

  const askForReading = useCallback(async () => {
    setReading(true)
    try {
      const res = await fetch('/api/match-survey/reading', { method: 'POST' })
      const json = await res.json().catch(() => null)
      const status: ReadingStatus = res.ok && json?.status === 'read' ? 'read' : json?.status === 'pending' ? 'pending' : 'failed'
      setState(s => (s ? { ...s, reading: { status, summary: json?.summary ?? null } } : s))
    } catch {
      setState(s => (s ? { ...s, reading: { status: 'failed', summary: null } } : s))
    } finally {
      setReading(false)
    }
  }, [])

  const load = useCallback(async () => {
    setLoadError(null)
    const res = await fetch('/api/match-survey').catch(() => null)
    const json = await res?.json().catch(() => null)
    if (!res?.ok || !json?.answers) {
      setLoadError(json?.error ?? 'Could not load your answers.')
      return
    }
    setState(json)
    setOn(json.enabled === true)
    // Saved answers the AI hasn't read (or couldn't): ask once more.
    if (json.saved && json.reading?.status !== 'read' && !asked.current) {
      asked.current = true
      void askForReading()
    }
  }, [askForReading])

  useEffect(() => { load() }, [load])

  async function toggle() {
    if (!state || switching) return
    const next = !on
    setSwitchError(null)
    setOn(next)
    if (!state.completed) return

    setSwitching(true)
    try {
      const res = await fetch('/api/match-survey', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ enabled: next }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        setOn(!next)
        setSwitchError(json.error ?? 'Could not change that. Please try again.')
        return
      }
      setState(s => (s ? { ...s, enabled: next } : s))
    } catch {
      setOn(!next)
      setSwitchError('Could not change that. Check your connection and try again.')
    } finally {
      setSwitching(false)
    }
  }

  async function saved() {
    setEditing(false)
    setOn(true)
    // Reload for the saved answers, then have them read.
    const res = await fetch('/api/match-survey').catch(() => null)
    const json = await res?.json().catch(() => null)
    if (json?.answers) setState(json)
    else setState(s => (s ? { ...s, completed: true, enabled: true, saved: true } : s))
    await askForReading()
  }

  const showForm = state && (!state.saved || editing)

  return (
    <AppShell title="Curated Introductions" description="Introductions from the LinkUp team">
      <div className="max-w-2xl mx-auto w-full px-5 pt-5 pb-10 space-y-6">
        {loadError ? (
          <div className="card card-pad text-center">
            <p className="text-sm text-red-500">{loadError}</p>
            <button onClick={load} className="btn btn-outline btn-sm mt-4">Try again</button>
          </div>
        ) : !state ? (
          <ContentLoader />
        ) : !state.eligible ? (
          <div className="card card-pad">
            <p className="text-sm text-green-900/60">Curated Introductions are for members of a LinkUp club.</p>
          </div>
        ) : (
          <>
            {/* The queue: where the "new match" notification lands. Shown
                while it's on — off means no introductions either way. */}
            {state.enabled && <RecommendedPartners variant="queue" />}

            <div className="card px-4 py-3.5">
              <div className="flex items-center justify-between gap-4">
                <label htmlFor="curated-introductions-switch" className="text-sm font-semibold text-green-950 cursor-pointer">
                  Turn on Curated Introductions
                </label>
                <button
                  id="curated-introductions-switch"
                  type="button"
                  role="switch"
                  aria-checked={on}
                  onClick={toggle}
                  disabled={switching}
                  className={`w-11 h-6 rounded-full transition-colors flex-shrink-0 relative focus-ring disabled:opacity-60 ${
                    on ? 'bg-green-800' : 'bg-green-900/15'
                  }`}
                >
                  <span className={`absolute top-0.5 left-0.5 w-5 h-5 rounded-full bg-white shadow transition-transform ${
                    on ? 'translate-x-5' : 'translate-x-0'
                  }`} />
                </button>
              </div>
              {on && !state.completed && (
                <p className="text-xs text-green-900/55 mt-2">Answer both steps below and submit to turn it on.</p>
              )}
              {switchError && <p className="text-xs text-red-500 mt-2">{switchError}</p>}
            </div>

            {/* Hidden rather than unmounted while off, so answers typed this
                visit survive switching it off and on again. */}
            <div hidden={!on}>
              {showForm ? (
                <WrittenAnswersForm
                  initial={state.answers}
                  saved={state.saved}
                  missingPrivate={state.missingPrivate}
                  onSaved={saved}
                />
              ) : (
                <Understood
                  reading={reading}
                  status={state.reading.status}
                  summary={state.reading.summary}
                  missingPrivate={state.missingPrivate}
                  onEdit={() => setEditing(true)}
                  onRetry={askForReading}
                />
              )}
            </div>
          </>
        )}

        {/* The paid service beside the free introductions (Greg, 2026-12-12). */}
        <Link href="/more/external-outreach" className="card px-4 py-3.5 flex items-center justify-between gap-4 hover:bg-green-50/40">
          <span>
            <span className="block text-sm font-semibold text-green-950">External Outreach</span>
            <span className="block text-xs text-green-900/55 mt-0.5">We reach up to 1,000 prospects a week who fit your Ideal Client Profile.</span>
          </span>
          <span aria-hidden="true" className="text-green-900/40">›</span>
        </Link>
      </div>
    </AppShell>
  )
}

function Understood({
  reading,
  status,
  summary,
  missingPrivate,
  onEdit,
  onRetry,
}: {
  reading: boolean
  status: ReadingStatus
  summary: SummarySection[] | null
  missingPrivate: string[]
  onEdit: () => void
  onRetry: () => void
}) {
  return (
    <div className="card card-pad space-y-5" aria-live="polite">
      <div>
        <h2 className="text-base font-semibold text-green-950">Here&apos;s what we understood</h2>
        <p className="text-xs text-green-900/55 leading-relaxed mt-1">
          The LinkUp team introduces you from this. If anything is wrong or missing, edit your answers and we&apos;ll read them again.
        </p>
      </div>

      {reading ? (
        <div className="flex items-center gap-3 text-sm text-green-900/70">
          <Spinner className="w-4 h-4" />
          Reading your answers. This takes about half a minute.
        </div>
      ) : status === 'read' && summary ? (
        <div className="space-y-4">
          {summary.map(s => (
            <section key={s.title}>
              <h3 className="section-label !mb-1.5">{s.title}</h3>
              <ul className="space-y-1">
                {s.lines.map((l, i) => (
                  <li key={i} className="text-sm text-green-950 leading-relaxed">{l}</li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      ) : (
        <div className="space-y-3">
          <p className="text-sm text-green-900/70">
            Your answers are saved and Curated Introductions is on.{' '}
            {status === 'failed'
              ? "We couldn't read them just now."
              : "We'll show what we understood here once they've been read."}
          </p>
          {status === 'failed' && (
            <button type="button" onClick={onRetry} className="btn btn-outline btn-sm">Try again</button>
          )}
        </div>
      )}

      {missingPrivate.length > 0 && (
        <p className="text-xs text-green-900/70 bg-gold/10 rounded-lg px-3 py-2 leading-relaxed">
          Please add your {missingPrivate.join(' and ')} on <a href="/more/profile" className="underline font-medium">your profile</a>.
          {' '}{missingPrivate.length > 1 ? "They're" : "It's"} private and used only for introductions.
        </p>
      )}

      <button type="button" onClick={onEdit} disabled={reading} className="btn btn-outline w-full disabled:opacity-50">
        Edit my answers
      </button>
    </div>
  )
}
