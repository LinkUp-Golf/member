'use client'

// Admin → Partners: a partner league's free month (BabesGolf first; Greg,
// 2026-12-07). Add the month's code, see who signed up, and download the
// list to send the partner. Rules: src/lib/partners/trial.ts.

import { useCallback, useEffect, useState } from 'react'
import { AdminPageHeader, AdminButton } from '@/components/admin/AdminUI'

interface CodeRow { id: string; code: string; issued_on: string; valid_until: string; uses: number }
interface TrialRow {
  id: string
  first_name: string
  last_name: string
  email: string
  phone: string
  started_on: string
  last_day: string
  code: string
  events: string[]
  status: 'active' | 'ended' | 'converted'
  signed_in: boolean
}
interface Data {
  partner: { key: string; name: string; join_path: string }
  today: string
  codes: CodeRow[]
  trials: TrialRow[]
}

const PARTNER = 'babesgolf'
const input = 'mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-sm text-gray-800 focus:border-green-600 focus:outline-none'

const STATUS: Record<TrialRow['status'], { label: string; cls: string }> = {
  active: { label: 'On trial', cls: 'bg-green-50 text-green-800' },
  ended: { label: 'Ended', cls: 'bg-gray-100 text-gray-600' },
  converted: { label: 'Became a member', cls: 'bg-amber-50 text-amber-800' },
}

function day(d: string): string {
  return new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })
}

export default function AdminPartnersPage() {
  const [data, setData] = useState<Data | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [code, setCode] = useState('')
  const [issuedOn, setIssuedOn] = useState('')
  const [saving, setSaving] = useState(false)
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/admin/partners?partner=${PARTNER}`)
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Could not load')
      setData(json)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load')
    }
  }, [])

  useEffect(() => { void load() }, [load])

  async function addCode(e: React.FormEvent) {
    e.preventDefault()
    setSaving(true)
    setMessage(null)
    const res = await fetch('/api/admin/partners', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ partner: PARTNER, code, issued_on: issuedOn || undefined }),
    })
    const json = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) return setMessage({ text: json.error ?? 'Could not add the code', ok: false })
    setCode('')
    setIssuedOn('')
    setMessage({ text: `${json.code.code} added`, ok: true })
    void load()
  }

  async function removeCode(c: CodeRow) {
    if (!confirm(`Remove ${c.code}? Nobody new can use it. Trials already started on it carry on.`)) return
    const res = await fetch(`/api/admin/partners/codes/${c.id}`, { method: 'DELETE' })
    if (!res.ok) return setMessage({ text: 'Could not remove the code', ok: false })
    void load()
  }

  if (error) {
    return (
      <div className="p-4 sm:p-8">
        <div className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error} <button type="button" className="underline" onClick={() => void load()}>Try again</button>
        </div>
      </div>
    )
  }
  if (!data) return <div className="p-4 sm:p-8 text-sm text-gray-400">Loading…</div>

  const link = typeof window !== 'undefined' ? `${window.location.origin}${data.partner.join_path}` : data.partner.join_path
  const counts = {
    active: data.trials.filter(t => t.status === 'active').length,
    converted: data.trials.filter(t => t.status === 'converted').length,
  }

  return (
    <div className="p-4 sm:p-8 max-w-5xl">
      <AdminPageHeader
        title={`Partners: ${data.partner.name}`}
        description={`A free month for ${data.partner.name} members. Share the sign-up link and this month's code; each person gets one free month, ever.`}
      />

      <section className="rounded-2xl border border-gray-100 bg-white p-5 mb-6">
        <h2 className="text-sm font-semibold text-gray-800">Sign-up link</h2>
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <code className="text-sm bg-gray-50 rounded-lg px-3 py-2 break-all">{link}</code>
          <AdminButton label="Copy" variant="ghost" size="sm" onClick={() => void navigator.clipboard?.writeText(link)} />
        </div>
      </section>

      <section className="rounded-2xl border border-gray-100 bg-white p-5 mb-6">
        <h2 className="text-sm font-semibold text-gray-800">Monthly codes</h2>
        <p className="text-xs text-gray-500 mt-1">A code works for 30 days from its start date, for any number of people.</p>

        <form onSubmit={addCode} className="mt-4 grid gap-3 sm:grid-cols-[1fr_180px_auto] items-end">
          <label className="block">
            <span className="text-xs font-semibold text-gray-600">New code</span>
            <input className={input} value={code} onChange={e => setCode(e.target.value)} placeholder="BabesGolf-Jan-27" />
          </label>
          <label className="block">
            <span className="text-xs font-semibold text-gray-600">Starts (blank = today)</span>
            <input type="date" className={input} value={issuedOn} onChange={e => setIssuedOn(e.target.value)} />
          </label>
          <AdminButton type="submit" label={saving ? 'Adding…' : 'Add code'} disabled={saving || !code.trim()} />
        </form>
        {message && <p className={`mt-2 text-sm ${message.ok ? 'text-green-700' : 'text-red-600'}`}>{message.text}</p>}

        {data.codes.length > 0 && (
          <table className="mt-4 w-full text-sm">
            <thead>
              <tr className="text-left text-xs text-gray-500">
                <th className="py-2 font-medium">Code</th>
                <th className="py-2 font-medium">Works</th>
                <th className="py-2 font-medium">Used by</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {data.codes.map(c => {
                const open = c.issued_on <= data.today && data.today <= c.valid_until
                return (
                  <tr key={c.id} className="border-t border-gray-100">
                    <td className="py-2 font-medium text-gray-800">{c.code}</td>
                    <td className="py-2 text-gray-600">
                      {day(c.issued_on)} to {day(c.valid_until)}
                      {!open && <span className="ml-2 text-xs text-gray-400">{c.valid_until < data.today ? 'closed' : 'not yet'}</span>}
                    </td>
                    <td className="py-2 text-gray-600">{c.uses}</td>
                    <td className="py-2 text-right">
                      <button type="button" className="text-xs text-red-600 hover:underline" onClick={() => void removeCode(c)}>Remove</button>
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
        )}
      </section>

      <section className="rounded-2xl border border-gray-100 bg-white p-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-semibold text-gray-800">Sign-ups</h2>
            <p className="text-xs text-gray-500 mt-1">
              {data.trials.length} signed up · {counts.active} on trial · {counts.converted} became members
            </p>
          </div>
          <a
            href={`/api/admin/partners?partner=${PARTNER}&format=csv`}
            className="rounded-xl bg-green-900 px-4 py-2 text-sm font-semibold text-white"
          >
            Download CSV
          </a>
        </div>

        {data.trials.length === 0 ? (
          <p className="mt-4 text-sm text-gray-400">Nobody has signed up yet.</p>
        ) : (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-gray-500">
                  <th className="py-2 pr-3 font-medium">Name</th>
                  <th className="py-2 pr-3 font-medium">Contact</th>
                  <th className="py-2 pr-3 font-medium">Signed up</th>
                  <th className="py-2 pr-3 font-medium">Status</th>
                  <th className="py-2 font-medium">Events joined</th>
                </tr>
              </thead>
              <tbody>
                {data.trials.map(t => (
                  <tr key={t.id} className="border-t border-gray-100 align-top">
                    <td className="py-2 pr-3 font-medium text-gray-800">
                      {t.first_name} {t.last_name}
                      {!t.signed_in && <div className="text-xs font-normal text-gray-400">Hasn’t signed in yet</div>}
                    </td>
                    <td className="py-2 pr-3 text-gray-600">
                      <div>{t.email}</div>
                      <div className="text-xs text-gray-400">{t.phone}</div>
                    </td>
                    <td className="py-2 pr-3 text-gray-600">
                      {day(t.started_on)}
                      <div className="text-xs text-gray-400">{t.code}</div>
                    </td>
                    <td className="py-2 pr-3">
                      <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-medium ${STATUS[t.status].cls}`}>{STATUS[t.status].label}</span>
                      {t.status === 'active' && <div className="text-xs text-gray-400 mt-1">until {day(t.last_day)}</div>}
                    </td>
                    <td className="py-2 text-gray-600">{t.events.length ? t.events.join(', ') : <span className="text-gray-400">None yet</span>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
    </div>
  )
}
