'use client'

// /insights/revenue — membership revenue (Greg, 2026-12-23), read live from
// Stripe each time it opens. Admins only: the API answers nobody else.

import { useCallback, useEffect, useState } from 'react'
import RevenueReportView from '@/components/insights/RevenueReport'
import type { LoadedReport } from '@/lib/revenue/load'
import type { Decision } from '@/lib/revenue/rules'

export default function RevenuePage() {
  const [report, setReport] = useState<LoadedReport | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/insights/revenue', { cache: 'no-store' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Could not load the revenue figures')
      setReport(json)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the revenue figures')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  async function decide(memberId: string, decision: Decision | null) {
    const res = await fetch(`/api/insights/revenue/decisions/${memberId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision }),
    }).catch(() => null)
    if (!res?.ok) { setError('Could not save that. Try again.'); return }
    await load()
  }

  return (
    <div className="p-4 sm:p-8 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold text-gray-900">Membership revenue</h1>
          <p className="text-sm text-gray-500 mt-1">Live from Stripe, before Stripe&rsquo;s fees.</p>
        </div>
        <button
          type="button"
          onClick={() => void load()}
          disabled={loading}
          className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-700 hover:border-gray-400 disabled:opacity-50"
        >
          {loading ? 'Reading Stripe…' : 'Refresh'}
        </button>
      </div>
      {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {!report && loading && <div className="h-64 animate-pulse rounded-2xl bg-gray-100" aria-hidden />}
      {report && <RevenueReportView report={report} onDecide={decide} />}
    </div>
  )
}
