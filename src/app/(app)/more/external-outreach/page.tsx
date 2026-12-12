'use client'

// External Outreach (Greg, 2026-12-12): the paid prospecting service offered
// beside Curated Introductions. The offer, then the Ideal Client Profile form
// with Discuss (Greg's 1:1 scheduler) and Start (a $500 invoice, due in 7
// days). While it's running the page shows the month and its invoice; once the
// 30 days are up it offers end / renew as is / renew with edits.
// Rules: src/lib/outreach/rules.ts. API: /api/outreach.

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import AppShell from '@/components/layout/AppShell'
import { ContentLoader, Spinner } from '@/components/ui/Loading'
import { cn } from '@/lib/utils'
import { ONE_ON_ONE_CALL_URL } from '@/lib/constants'
import {
  COMPANY_SIZES_BY,
  EMPTY_ICP,
  EXPERIENCE_OPTIONS,
  MESSAGE_MAX,
  OTHER_MAX,
  OUTREACH_INDUSTRIES,
  OUTREACH_ROLES,
  icpIsEmpty,
  type Icp,
  type OutreachStage,
  type PeriodStatus,
  type SizeMetric,
} from '@/lib/outreach/rules'

interface PeriodView {
  status: PeriodStatus
  started_at: string
  ends_at: string
  invoice_url: string | null
  invoice_number: string | null
}

interface State {
  stage: OutreachStage
  period: PeriodView | null
  icp: Icp
}

function day(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' })
}

export default function ExternalOutreachPage() {
  const [state, setState] = useState<State | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [icp, setIcp] = useState<Icp>(EMPTY_ICP)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [notice, setNotice] = useState<string | null>(null)
  const [editingRenewal, setEditingRenewal] = useState(false)

  const load = useCallback(async () => {
    setLoadError(null)
    const res = await fetch('/api/outreach').catch(() => null)
    const json = await res?.json().catch(() => null)
    if (!res?.ok || !json?.stage) {
      setLoadError(json?.error ?? 'Could not load External Outreach.')
      return
    }
    setState(json)
    setIcp({ ...EMPTY_ICP, ...json.icp })
  }, [])

  useEffect(() => { void load() }, [load])

  async function send(action: 'start' | 'renew' | 'renew_edited' | 'end') {
    setError(null)
    setNotice(null)
    if ((action === 'start' || action === 'renew_edited') && icpIsEmpty(icp)) {
      setError('Choose at least one: industry, company size, role or years of experience.')
      return
    }
    const confirmText = {
      start: 'Start External Outreach? We’ll email you a $500 invoice for the first 30 days, due in 7 days.',
      renew: 'Renew External Outreach as is? We’ll email you a $500 invoice for the next 30 days, due in 7 days.',
      renew_edited: 'Renew External Outreach with these changes? We’ll email you a $500 invoice for the next 30 days, due in 7 days.',
      end: 'End External Outreach? We’ll stop reaching out on your behalf.',
    }[action]
    if (!window.confirm(confirmText)) return

    setBusy(action)
    try {
      const res = await fetch('/api/outreach', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, ...icp }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) {
        setError(json.error ?? 'Something went wrong. Please try again.')
        return
      }
      setEditingRenewal(false)
      setNotice(
        action === 'end'
          ? 'External Outreach has ended. Thank you for using it.'
          : 'Thank you. Your invoice is on its way by email, and we’ll be in touch.',
      )
      await load()
      window.scrollTo({ top: 0, behavior: 'smooth' })
    } catch {
      setError('Could not reach LinkUp. Check your connection and try again.')
    } finally {
      setBusy(null)
    }
  }

  // Logged on the way out; the link opens the scheduler itself so no popup
  // blocker stands in the way.
  function discuss() {
    void fetch('/api/outreach', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'discuss', ...icp }),
      keepalive: true,
    }).catch(() => {})
  }

  const showForm = state && (state.stage === 'none' || editingRenewal)

  return (
    <AppShell title="External Outreach" description="Prospecting outreach on your behalf">
      <div className="max-w-2xl mx-auto w-full px-5 pt-5 pb-10 space-y-6">
        <Link href="/more/match-profile" className="text-xs font-semibold text-green-700 hover:underline">
          ← Curated Introductions
        </Link>

        <div className="card card-pad space-y-3 text-sm text-green-950 leading-relaxed">
          <h2 className="text-base font-semibold">External Outreach</h2>
          <p>
            LinkUp Golf provides intra-membership introductions as a free membership benefit. Members can also opt to
            use the external outreach service. You define your Ideal Client Profile in terms of industry, company size,
            role, and/or years of experience. We reach out to a max of 1,000 people aligned with your ICP per week. The
            outreach comes from LinkUp Golf, not you personally. You can edit the message. You get the list of prospects
            we contacted. When a positive response comes in, you decide if you want to meet them over a round of golf at
            Aviara or at your club. You decide if you want to pay for the prospect&apos;s golf round or not.
          </p>
          <p>
            The service costs $500 per month, is cancellable anytime, and includes a max of 4,000 outreaches per month,
            the prospect list contact details, and the introductory email to the opt-ins you select.
          </p>
        </div>

        {notice && <p className="text-sm text-green-800 bg-green-50 rounded-xl px-4 py-3">{notice}</p>}

        {loadError ? (
          <div className="card card-pad text-center">
            <p className="text-sm text-red-500">{loadError}</p>
            <button onClick={load} className="btn btn-outline btn-sm mt-4">Try again</button>
          </div>
        ) : !state ? (
          <ContentLoader />
        ) : (
          <>
            {state.stage !== 'none' && state.period && (
              <PeriodCard
                stage={state.stage}
                period={state.period}
                busy={busy}
                editing={editingRenewal}
                onEnd={() => send('end')}
                onRenew={() => send('renew')}
                onEdit={() => setEditingRenewal(true)}
              />
            )}

            {showForm && (
              <IcpForm icp={icp} onChange={setIcp} />
            )}

            {error && <p className="text-sm text-red-500">{error}</p>}

            {state.stage === 'none' && (
              <div className="flex gap-3">
                <a
                  href={ONE_ON_ONE_CALL_URL}
                  target="_blank"
                  rel="noopener noreferrer"
                  onClick={discuss}
                  className="btn btn-outline flex-1"
                >
                  Discuss
                </a>
                <button type="button" onClick={() => send('start')} disabled={!!busy} className="btn btn-gold flex-1 disabled:opacity-50">
                  {busy === 'start' ? <Spinner className="w-4 h-4" /> : 'Start'}
                </button>
              </div>
            )}

            {editingRenewal && (
              <div className="flex gap-3">
                <button type="button" onClick={() => setEditingRenewal(false)} className="btn btn-outline flex-1">Cancel</button>
                <button type="button" onClick={() => send('renew_edited')} disabled={!!busy} className="btn btn-gold flex-1 disabled:opacity-50">
                  {busy === 'renew_edited' ? <Spinner className="w-4 h-4" /> : 'Renew with these changes'}
                </button>
              </div>
            )}
          </>
        )}
      </div>
    </AppShell>
  )
}

function PeriodCard({
  stage,
  period,
  busy,
  editing,
  onEnd,
  onRenew,
  onEdit,
}: {
  stage: OutreachStage
  period: PeriodView
  busy: string | null
  editing: boolean
  onEnd: () => void
  onRenew: () => void
  onEdit: () => void
}) {
  const invoice =
    period.status === 'paid' ? 'Paid'
    : period.status === 'invoiced' ? 'Invoice sent, due within 7 days'
    : 'Invoice on its way'

  return (
    <div className="card card-pad space-y-3">
      <h2 className="text-base font-semibold text-green-950">
        {stage === 'renewal' ? 'Your 30 days are up' : 'External Outreach is running'}
      </h2>
      <p className="text-sm text-green-900/70">
        {day(period.started_at)} to {day(period.ends_at)} · {invoice}
        {period.invoice_url && period.status !== 'paid' && (
          <>
            {' · '}
            <a href={period.invoice_url} target="_blank" rel="noopener noreferrer" className="underline font-medium">
              Pay invoice
            </a>
          </>
        )}
      </p>

      {stage === 'renewal' ? (
        <>
          <p className="text-sm text-green-950">Would you like to continue?</p>
          {!editing && (
            <div className="grid gap-2 sm:grid-cols-3">
              <button type="button" onClick={onEnd} disabled={!!busy} className="btn btn-outline disabled:opacity-50">
                {busy === 'end' ? <Spinner className="w-4 h-4" /> : 'End the service'}
              </button>
              <button type="button" onClick={onRenew} disabled={!!busy} className="btn btn-gold disabled:opacity-50">
                {busy === 'renew' ? <Spinner className="w-4 h-4" /> : 'Renew as is'}
              </button>
              <button type="button" onClick={onEdit} disabled={!!busy} className="btn btn-outline disabled:opacity-50">
                Renew with edits
              </button>
            </div>
          )}
        </>
      ) : (
        <>
          <p className="text-xs text-green-900/55">
            We&apos;ll ask you on {day(period.ends_at)} whether to renew. To change your Ideal Client Profile or
            outreach message before then, reply to any of our emails.
          </p>
          <button type="button" onClick={onEnd} disabled={!!busy} className="text-xs font-semibold text-red-600 hover:underline disabled:opacity-50">
            {busy === 'end' ? 'Ending…' : 'End the service'}
          </button>
        </>
      )}
    </div>
  )
}

function Chips({
  options,
  selected,
  onToggle,
}: {
  options: readonly string[]
  selected: string[]
  onToggle: (value: string) => void
}) {
  return (
    <div className="flex flex-wrap gap-2 mt-2.5">
      {options.map(o => (
        <button
          key={o}
          type="button"
          aria-pressed={selected.includes(o)}
          onClick={() => onToggle(o)}
          className={cn('chip', selected.includes(o) && 'active')}
        >
          {o}
        </button>
      ))}
    </div>
  )
}

function IcpForm({ icp, onChange }: { icp: Icp; onChange: (icp: Icp) => void }) {
  const toggle = (key: 'industries' | 'company_sizes' | 'roles' | 'experience') => (value: string) => {
    const list = icp[key]
    onChange({ ...icp, [key]: list.includes(value) ? list.filter(v => v !== value) : [...list, value] })
  }
  const setMetric = (metric: SizeMetric) => {
    if (metric !== icp.size_metric) onChange({ ...icp, size_metric: metric, company_sizes: [] })
  }

  return (
    <div className="card card-pad space-y-6">
      <div>
        <h2 className="text-base font-semibold text-green-950">Your Ideal Client Profile</h2>
        <p className="text-xs text-green-900/55 leading-relaxed mt-1">
          Choose as many as you like in each. Leave a question blank if it doesn&apos;t matter to you.
        </p>
      </div>

      <fieldset>
        <legend className="text-sm font-semibold text-green-950">Industry</legend>
        <Chips options={OUTREACH_INDUSTRIES} selected={icp.industries} onToggle={toggle('industries')} />
        <input
          className="input mt-2.5"
          placeholder="Another industry (optional)"
          maxLength={OTHER_MAX}
          value={icp.industry_other}
          onChange={e => onChange({ ...icp, industry_other: e.target.value })}
        />
      </fieldset>

      <fieldset>
        <legend className="text-sm font-semibold text-green-950">Company size</legend>
        <div className="inline-flex mt-2.5 rounded-xl bg-green-900/5 p-1" role="radiogroup" aria-label="Measure company size by">
          {(['employees', 'revenue'] as const).map(m => (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={icp.size_metric === m}
              onClick={() => setMetric(m)}
              className={cn(
                'px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors',
                icp.size_metric === m ? 'bg-white text-green-950 shadow-sm' : 'text-green-900/60',
              )}
            >
              {m === 'employees' ? 'By employees' : 'By revenue'}
            </button>
          ))}
        </div>
        <Chips options={COMPANY_SIZES_BY[icp.size_metric]} selected={icp.company_sizes} onToggle={toggle('company_sizes')} />
      </fieldset>

      <fieldset>
        <legend className="text-sm font-semibold text-green-950">Role</legend>
        <Chips options={OUTREACH_ROLES} selected={icp.roles} onToggle={toggle('roles')} />
        <input
          className="input mt-2.5"
          placeholder="Another role (optional)"
          maxLength={OTHER_MAX}
          value={icp.role_other}
          onChange={e => onChange({ ...icp, role_other: e.target.value })}
        />
      </fieldset>

      <fieldset>
        <legend className="text-sm font-semibold text-green-950">Years of experience</legend>
        <Chips options={EXPERIENCE_OPTIONS} selected={icp.experience} onToggle={toggle('experience')} />
      </fieldset>

      <div>
        <label htmlFor="outreach-message" className="text-sm font-semibold text-green-950">
          Outreach message <span className="font-normal text-green-900/45">(optional)</span>
        </label>
        <p className="text-xs text-green-900/50 mt-1 leading-relaxed">
          What you&apos;d like prospects to hear. Leave it blank and we&apos;ll draft one with you.
        </p>
        <textarea
          id="outreach-message"
          className="input mt-2.5 min-h-[7rem]"
          maxLength={MESSAGE_MAX}
          value={icp.message}
          onChange={e => onChange({ ...icp, message: e.target.value })}
        />
      </div>
    </div>
  )
}
