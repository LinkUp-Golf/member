'use client'

// Admin → Curated Introductions → Industries & roles. The lists grow by
// themselves when members' words name one that isn't there (Greg,
// 2026-12-03); this is where an admin folds a near-duplicate into another
// ("Merge"). Readings keep the old id and every reader follows the merge, so
// nothing is rewritten, a merge takes effect everywhere at once, and Undo
// puts it back the same way.
// Data: GET/POST /api/admin/matching/categories.

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { ArrowLeft } from 'lucide-react'
import { AdminCard, AdminPageHeader, Badge } from '@/components/admin/AdminUI'
import { ContentLoader, Spinner } from '@/components/ui/Loading'

interface Row {
  id: string
  kind: 'industry' | 'role'
  label: string
  source: 'seed' | 'member' | 'admin'
  mergedInto: string | null
  createdAt: string
  members: number
}

export default function CategoriesPage() {
  const [rows, setRows] = useState<Row[] | null>(null)
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    const res = await fetch('/api/admin/matching/categories').catch(() => null)
    const json = await res?.json().catch(() => null)
    if (!res?.ok || !json?.categories) setError(json?.error ?? 'Could not load the categories.')
    else setRows(json.categories)
  }, [])

  useEffect(() => { load() }, [load])

  return (
    <div className="p-4 sm:p-8 max-w-3xl">
      <Link href="/admin/matching" className="inline-flex items-center gap-1.5 text-sm text-gray-500 mb-3">
        <ArrowLeft className="w-4 h-4" /> Curated Introductions
      </Link>
      <AdminPageHeader
        title="Industries & roles"
        description="Members' answers are filed under these. New ones are added when a member's words name one that isn't listed. If two mean the same thing, merge one into the other."
      />
      {error ? (
        <AdminCard>
          <div className="py-8 text-center">
            <p className="text-sm text-red-500">{error}</p>
            <button onClick={load} className="btn btn-outline btn-sm mt-4">Try again</button>
          </div>
        </AdminCard>
      ) : !rows ? (
        <ContentLoader />
      ) : (
        <div className="space-y-6">
          <KindList title="Industries" rows={rows.filter(r => r.kind === 'industry')} all={rows} onMerged={load} />
          <KindList title="Roles" rows={rows.filter(r => r.kind === 'role')} all={rows} onMerged={load} />
        </div>
      )}
    </div>
  )
}

function KindList({ title, rows, all, onMerged }: { title: string; rows: Row[]; all: Row[]; onMerged: () => void }) {
  const labelOf = (id: string | null) => all.find(r => r.id === id)?.label ?? ''
  const active = rows.filter(r => !r.mergedInto)
  const merged = rows.filter(r => r.mergedInto)
  // New ones first: they're the ones that may need merging.
  const ordered = [...active.filter(r => r.source === 'member'), ...active.filter(r => r.source !== 'member')]

  async function undo(r: Row) {
    const res = await fetch('/api/admin/matching/categories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fromId: r.id, intoId: null }),
    }).catch(() => null)
    if (res?.ok) onMerged()
    else window.alert('Could not undo that merge. Please try again.')
  }

  return (
    <AdminCard title={`${title} · ${active.length}`}>
      <ul className="-my-2 divide-y divide-gray-50">
        {ordered.map(r => (
          <CategoryRow key={r.id} row={r} targets={active.filter(t => t.id !== r.id)} onMerged={onMerged} />
        ))}
      </ul>
      {merged.length > 0 && (
        <div className="mt-4 pt-3 border-t border-gray-100">
          <p className="text-xs text-gray-400 mb-1.5">Merged</p>
          <ul className="space-y-1">
            {merged.map(r => (
              <li key={r.id} className="text-xs text-gray-500 flex flex-wrap items-center gap-x-3">
                <span>{r.label} <span className="text-gray-400">→ {labelOf(r.mergedInto)}</span></span>
                <button type="button" onClick={() => undo(r)} className="font-medium text-green-800 hover:underline">Undo</button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </AdminCard>
  )
}

function CategoryRow({ row: r, targets, onMerged }: { row: Row; targets: Row[]; onMerged: () => void }) {
  const [open, setOpen] = useState(false)
  const [into, setInto] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function merge() {
    const target = targets.find(t => t.id === into)
    if (!target) return
    if (!window.confirm(`Merge "${r.label}" into "${target.label}"? Members filed under "${r.label}" will count as "${target.label}" from now on.`)) return
    setBusy(true)
    setError(null)
    const res = await fetch('/api/admin/matching/categories', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fromId: r.id, intoId: into }),
    }).catch(() => null)
    const json = await res?.json().catch(() => null)
    setBusy(false)
    if (res?.ok) onMerged()
    else setError(json?.error ?? 'Could not merge. Please try again.')
  }

  return (
    <li className="py-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="text-sm text-gray-900">{r.label}</span>
          {r.source === 'member' && <Badge label="New" colour="gold" />}
        </div>
        <div className="flex items-center gap-3">
          <span className="text-xs text-gray-400 tabular-nums">
            {r.members} {r.members === 1 ? 'member' : 'members'}
          </span>
          <button type="button" onClick={() => setOpen(v => !v)} className="text-xs font-medium text-green-800 hover:underline">
            {open ? 'Cancel' : 'Merge'}
          </button>
        </div>
      </div>
      {open && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          <label htmlFor={`into-${r.id}`} className="text-xs text-gray-500">Merge into</label>
          <select
            id={`into-${r.id}`}
            value={into}
            onChange={e => setInto(e.target.value)}
            className="rounded-lg border border-gray-200 px-2 py-1.5 text-sm text-gray-800 max-w-full"
          >
            <option value="">Choose…</option>
            {targets.map(t => <option key={t.id} value={t.id}>{t.label}</option>)}
          </select>
          <button type="button" onClick={merge} disabled={!into || busy} className="btn btn-primary btn-sm disabled:opacity-40">
            {busy ? <Spinner className="w-4 h-4" /> : 'Merge'}
          </button>
          {error && <p className="text-xs text-red-500 w-full">{error}</p>}
        </div>
      )}
    </li>
  )
}
