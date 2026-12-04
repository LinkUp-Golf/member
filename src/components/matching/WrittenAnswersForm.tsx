'use client'

// ============================================================
// Curated Introductions, Phase 3: the five written answers, in two steps
// (Describe Yourself, Describe Your Ideal Match), on /more/match-profile.
// The prompts and the rules are in src/lib/matching/reading/rules.ts.
//
// Answers start from the profile's three summaries when the member hasn't
// written any (startingAnswers). Saving turns Curated Introductions on;
// the AI reads the answers afterwards (the page asks for that).
// ============================================================

import { useRef, useState } from 'react'
import Link from 'next/link'
import { Check } from 'lucide-react'
import { Spinner } from '@/components/ui/Loading'
import { cn } from '@/lib/utils'
import {
  ANSWER_PROMPTS,
  MAX_ANSWER_LENGTH,
  REQUIRED_ANSWERS,
  type AnswerKey,
  type Answers,
} from '@/lib/matching/reading/rules'

const STEPS = [
  { key: 'self', title: 'Describe Yourself', intro: 'Who you are, in your own words. The LinkUp team introduces members from these answers.' },
  { key: 'match', title: 'Describe Your Ideal Match', intro: "The people you'd like to meet, and the kind of round you enjoy." },
] as const

/** What each answer might include. The member decides what to say. */
const HINTS: Record<AnswerKey, string> = {
  about_person: 'Who you are off the course, and what matters to you.',
  about_business: 'Your industry, your role, the size of your company, and what you offer. You can paste your LinkedIn About section here.',
  about_golfer: 'Your handicap or skill, your pace and attitude, when you like to play, and your habits on the course.',
  want_business: "The industries, roles or kinds of companies, and what you'd hope comes of it. For example: \"Commercial real estate brokers and property managers who could refer clients; I can help their tenants with office cleaning.\"",
  want_golfer: 'Your pace, how seriously you take the rules, betting, music, smoking, drinking. Say plainly anything you won\'t put up with.',
}

const isRequired = (k: AnswerKey) => REQUIRED_ANSWERS.includes(k)

interface Props {
  initial: Answers
  /** True once they've saved written answers before; false means these came from the profile, or are blank. */
  saved: boolean
  /** Private details missing from their profile ("gender", "date of birth"). */
  missingPrivate: string[]
  onSaved: () => void
}

export default function WrittenAnswersForm({ initial, saved, missingPrivate, onSaved }: Props) {
  const [answers, setAnswers] = useState<Answers>(initial)
  const [step, setStep] = useState(0)
  const [checked, setChecked] = useState<Record<number, boolean>>({})
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const top = useRef<HTMLDivElement>(null)

  const prefilled = !saved && ['about_person', 'about_business', 'about_golfer'].some(k => initial[k as AnswerKey])
  const prompts = (i: number) => ANSWER_PROMPTS.filter(p => p.step === (STEPS[i] ?? STEPS[0]).key)
  const missingOn = (i: number) => prompts(i).filter(p => isRequired(p.key) && !answers[p.key].trim()).map(p => p.key)
  const tooLong = (k: AnswerKey) => answers[k].length > MAX_ANSWER_LENGTH

  function show(i: number) {
    setStep(i)
    top.current?.scrollIntoView({ block: 'start', behavior: 'smooth' })
  }

  function next() {
    setChecked(c => ({ ...c, [step]: true }))
    if (missingOn(step).length || prompts(step).some(p => tooLong(p.key))) return
    show(step + 1)
  }

  async function submit() {
    setChecked({ 0: true, 1: true })
    if (missingOn(0).length) { show(0); return }
    if (missingOn(1).length || ANSWER_PROMPTS.some(p => tooLong(p.key))) return
    setSaving(true)
    setError(null)
    try {
      const res = await fetch('/api/match-survey', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ answers }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setError(json.error ?? 'Could not save your answers. Please try again.'); return }
      onSaved()
    } catch {
      setError('Could not save your answers. Check your connection and try again.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <div ref={top} className="space-y-5 scroll-mt-20">
      <nav aria-label="Steps">
        <ol className="grid grid-cols-2 gap-2">
          {STEPS.map((s, i) => {
            const current = i === step
            const done = i === 0 && !current && missingOn(0).length === 0
            return (
              <li key={s.key} className="min-w-0">
                <button
                  type="button"
                  onClick={() => show(i)}
                  aria-current={current ? 'step' : undefined}
                  className={cn(
                    'w-full h-full flex items-center gap-2.5 rounded-xl border px-3 py-2.5 text-left transition-colors focus-ring',
                    current ? 'border-green-900 bg-white shadow-sm' : 'border-green-900/10 bg-white/60 hover:bg-white',
                  )}
                >
                  <span
                    aria-hidden
                    className={cn(
                      'w-7 h-7 rounded-full flex-shrink-0 flex items-center justify-center text-xs font-bold',
                      current ? 'bg-green-900 text-gold' : done ? 'bg-green-100 text-green-900' : 'bg-green-900/[0.07] text-green-900/50',
                    )}
                  >
                    {done ? <Check className="w-3.5 h-3.5" strokeWidth={3} /> : i + 1}
                  </span>
                  <span className="min-w-0">
                    <span className="block text-[10px] font-semibold uppercase tracking-wider text-green-900/45">Step {i + 1} of 2</span>
                    <span className={cn('block text-[13px] font-semibold leading-snug', current ? 'text-green-950' : 'text-green-900/60')}>
                      {s.title}
                    </span>
                  </span>
                </button>
              </li>
            )
          })}
        </ol>
      </nav>

      <div className="card card-pad space-y-6">
        <div>
          <h2 className="text-base font-semibold text-green-950">{(STEPS[step] ?? STEPS[0]).title}</h2>
          <p className="text-xs text-green-900/55 leading-relaxed mt-1">{(STEPS[step] ?? STEPS[0]).intro}</p>
          {step === 0 && prefilled && (
            <p className="text-xs text-green-900/70 bg-green-50 rounded-lg px-3 py-2 mt-3 leading-relaxed">
              We started these from your profile. Add anything you&apos;d only tell the LinkUp team.
            </p>
          )}
          {step === 0 && missingPrivate.length > 0 && (
            <p className="text-xs text-green-900/70 bg-gold/10 rounded-lg px-3 py-2 mt-3 leading-relaxed">
              Please add your {missingPrivate.join(' and ')} on{' '}
              <Link href="/more/profile" className="underline font-medium">your profile</Link>.
              {' '}{missingPrivate.length > 1 ? "They're" : "It's"} private and used only for introductions; &ldquo;Prefer not to say&rdquo; is fine.
            </p>
          )}
        </div>

        {prompts(step).map(p => {
          const missing = checked[step] && isRequired(p.key) && !answers[p.key].trim()
          const over = tooLong(p.key)
          const errorId = `answer-${p.key}-error`
          return (
            <div key={p.key} className="min-w-0">
              <label htmlFor={`answer-${p.key}`} className="text-sm font-semibold text-green-950 leading-snug">
                {p.label}
                {!isRequired(p.key) && <span className="font-normal text-green-900/45"> (optional)</span>}
              </label>
              <p className="text-xs text-green-900/50 mt-1 leading-relaxed">{HINTS[p.key]}</p>
              <textarea
                id={`answer-${p.key}`}
                className={cn('input mt-2.5 min-h-[7rem]', (missing || over) && 'border-red-400')}
                rows={4}
                value={answers[p.key]}
                onChange={e => setAnswers(a => ({ ...a, [p.key]: e.target.value }))}
                aria-invalid={missing || over}
                aria-describedby={missing || over ? errorId : undefined}
              />
              {(missing || over) && (
                <p id={errorId} className="text-xs font-medium text-red-500 mt-1.5">
                  {over ? `Please keep this under ${MAX_ANSWER_LENGTH} characters.` : 'Please answer this one.'}
                </p>
              )}
            </div>
          )
        })}

        {step === 1 && (
          <p className="text-xs text-green-900/50 leading-relaxed">
            Your answers are private: only the LinkUp team sees them, never other members. An AI service reads them to
            help the team suggest introductions, and the team approves every one.
          </p>
        )}
      </div>

      <div className="space-y-3">
        {error && <p className="text-sm text-red-500">{error}</p>}
        <div className="flex gap-3">
          {step > 0 && (
            <button type="button" onClick={() => show(step - 1)} className="btn btn-outline flex-1">Back</button>
          )}
          {step === 0 ? (
            <button type="button" onClick={next} className="btn btn-gold flex-1">Continue</button>
          ) : (
            <button
              type="button"
              onClick={submit}
              disabled={saving}
              className="btn btn-gold flex-1 disabled:opacity-50 disabled:cursor-not-allowed"
            >
              {saving ? <Spinner className="w-4 h-4" /> : saved ? 'Save changes' : 'Submit'}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
