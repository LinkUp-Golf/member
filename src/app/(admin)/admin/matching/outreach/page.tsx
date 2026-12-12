'use client'

// Admin → Curated Introductions → External Outreach (Greg, 2026-12-12).
// Who is running the paid outreach service and their invoices, and the log of
// every form members sent (Discuss, Start, renewals), downloadable as a CSV.
// Rules: src/lib/outreach/rules.ts.

import Link from 'next/link'
import { useCallback, useEffect, useState } from 'react'
import { AdminPageHeader } from '@/components/admin/AdminUI'

interface RequestRow {
  id: string
  created_at: string
  member_name: string
  member_email: string
  action: 'discuss' | 'start' | 'renew' | 'renew_edited'
  industry: string
  role: string
  size_headcount: string
  size_revenue: string
  experience: string[]
  message: string
}
interface PeriodRow {
  id: string
  member_name: string
  status: 'pending' | 'invoiced' | 'paid' | 'void' | 'ended'
  started_at: string
  ends_at: string
  invoice_url: string | null
  invoice_number: string | null
  renewal_email_sent_at: string | null
  stage: 'none' | 'active' | 'renewal' | 'history'
}

const ACTION: Record<RequestRow['action'], string> = {
  discuss: 'Discuss',
  start: 'Start',
  renew: 'Renew as is',
  renew_edited: 'Renew with edits',
}

const STATUS: Record<PeriodRow['status'], { label: string; cls: string }> = {
  pending: { label: 'Not invoiced', cls: 'bg-red-50 text-red-700' },
  invoiced: { label: 'Invoiced', cls: 'bg-amber-50 text-amber-800' },
  paid: { label: 'Paid', cls: 'bg-green-50 text-green-800' },
  void: { label: 'Voided', cls: 'bg-gray-100 text-gray-600' },
  ended: { label: 'Ended', cls: 'bg-gray-100 text-gray-600' },
}

function day(iso: string): string {
  return new Date(iso).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })
}

function list(values: string[]): string {
  return values.join(', ') || '—'
}

export default function AdminExternalOutreachPage() {
  const [data, setData] = useState<{ requests: RequestRow[]; periods: PeriodRow[] } | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/admin/outreach')
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Could not load')
      setData(json)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load')
    }
  }, [])

  useEffect(() => { void load() }, [load])

  return (
    <div className="p-4 sm:p-8 max-w-6xl">
      <AdminPageHeader
        title="External Outreach"
        description="Members who use the paid outreach service, and every Ideal Client Profile they sent."
        action={<Link href="/admin/matching" className="btn btn-outline btn-sm">Back to Curated Introductions</Link>}
      />

      {error ? (
        <div className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error} <button type="button" className="underline" onClick={() => void load()}>Try again</button>
        </div>
      ) : !data ? (
        <div className="text-sm text-gray-400">Loading…</div>
      ) : (
        <>
          <section className="rounded-2xl border border-gray-100 bg-white p-5 mb-6">
            <h2 className="text-sm font-semibold text-gray-800">Subscriptions</h2>
            <p className="text-xs text-gray-500 mt-1">
              Each Start or renewal is 30 days and one $500 invoice. Void an invoice in Stripe to let it go.
            </p>
            {data.periods.length === 0 ? (
              <p className="mt-4 text-sm text-gray-400">Nobody has started yet.</p>
            ) : (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="text-left text-xs text-gray-500">
                      <th className="py-2 pr-3 font-medium">Member</th>
                      <th className="py-2 pr-3 font-medium">30 days</th>
                      <th className="py-2 pr-3 font-medium">Invoice</th>
                      <th className="py-2 font-medium">Renewal</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.periods.map(p => (
                      <tr key={p.id} className={`border-t border-gray-100 ${p.stage === 'history' ? 'text-gray-400' : ''}`}>
                        <td className="py-2 pr-3 font-medium">{p.member_name || '—'}</td>
                        <td className="py-2 pr-3">{day(p.started_at)} to {day(p.ends_at)}</td>
                        <td className="py-2 pr-3">
                          <span className={`inline-block rounded-full px-2 py-0.5 text-xs font-semibold ${STATUS[p.status].cls}`}>{STATUS[p.status].label}</span>
                          {p.invoice_url && (
                            <a href={p.invoice_url} target="_blank" rel="noopener noreferrer" className="ml-2 text-xs underline">
                              {p.invoice_number ?? 'View'}
                            </a>
                          )}
                        </td>
                        <td className="py-2 text-xs">
                          {p.stage === 'renewal'
                            ? (p.renewal_email_sent_at ? `Asked ${day(p.renewal_email_sent_at)}, no answer yet` : 'Due, email goes out today')
                            : p.stage === 'active' ? 'Running' : p.stage === 'history' ? 'Earlier month' : '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>

          <section className="rounded-2xl border border-gray-100 bg-white p-5">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h2 className="text-sm font-semibold text-gray-800">Log</h2>
                <p className="text-xs text-gray-500 mt-1">{data.requests.length} sent, newest first</p>
              </div>
              <a href="/api/admin/outreach?format=csv" className="rounded-xl bg-green-900 px-4 py-2 text-sm font-semibold text-white">
                Download CSV
              </a>
            </div>
            {data.requests.length === 0 ? (
              <p className="mt-4 text-sm text-gray-400">Nothing sent yet.</p>
            ) : (
              <div className="mt-4 overflow-x-auto">
                <table className="w-full text-sm align-top">
                  <thead>
                    <tr className="text-left text-xs text-gray-500">
                      <th className="py-2 pr-3 font-medium">Sent</th>
                      <th className="py-2 pr-3 font-medium">Member</th>
                      <th className="py-2 pr-3 font-medium">Button</th>
                      <th className="py-2 pr-3 font-medium">Industry</th>
                      <th className="py-2 pr-3 font-medium">Role</th>
                      <th className="py-2 pr-3 font-medium">Company size</th>
                      <th className="py-2 font-medium">Experience</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.requests.map(r => (
                      <tr key={r.id} className="border-t border-gray-100 align-top">
                        <td className="py-2 pr-3 whitespace-nowrap">{day(r.created_at)}</td>
                        <td className="py-2 pr-3">
                          <div className="font-medium">{r.member_name || '—'}</div>
                          <div className="text-xs text-gray-500">{r.member_email}</div>
                        </td>
                        <td className="py-2 pr-3 whitespace-nowrap">{ACTION[r.action]}</td>
                        <td className="py-2 pr-3">{r.industry || '—'}</td>
                        <td className="py-2 pr-3">{r.role || '—'}</td>
                        <td className="py-2 pr-3">
                          {r.size_headcount && <div>Headcount: {r.size_headcount}</div>}
                          {r.size_revenue && <div>Revenue: {r.size_revenue}</div>}
                          {!r.size_headcount && !r.size_revenue && '—'}
                        </td>
                        <td className="py-2">
                          {list(r.experience)}
                          {r.message && <div className="mt-1 text-xs text-gray-500 whitespace-pre-line">Message: {r.message}</div>}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </section>
        </>
      )}
    </div>
  )
}
