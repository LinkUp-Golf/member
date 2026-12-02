'use client'

// Admins: place each community member in their slots (one or more), with a
// level and a company stage. The app's suggestions are pre-ticked for anyone
// not classified yet; nothing counts until it's saved.

import { forwardRef, useMemo, useState } from 'react'
import { cn } from '@/lib/utils'
import type { Level, MixSlot, Stage } from '@/lib/insights/mix'
import type { InsightsMember } from './types'

type Tab = 'needs' | 'all'

const ClassifyMembers = forwardRef<HTMLElement, {
  communityId: string
  members: InsightsMember[]
  slots: MixSlot[]
  levels: { value: Level; label: string; hint: string }[]
  stages: { value: Stage; label: string }[]
  onSaved: () => void
}>(function ClassifyMembers({ communityId, members, slots, levels, stages, onSaved }, ref) {
  const needs = members.filter(m => m.needsClassifying)
  const [tab, setTab] = useState<Tab>(needs.length > 0 ? 'needs' : 'all')
  const [query, setQuery] = useState('')
  const [openId, setOpenId] = useState<string | null>(null)

  const slotName = useMemo(() => new Map(slots.map(s => [s.id, s.name])), [slots])
  const list = (tab === 'needs' ? needs : members).filter(m => {
    const q = query.trim().toLowerCase()
    return !q || [m.name, m.email, m.title, m.company, m.industry].some(v => v?.toLowerCase().includes(q))
  })

  return (
    <section ref={ref} className="rounded-2xl border border-gray-100 bg-white p-4 sm:p-5 shadow-sm scroll-mt-4">
      <h3 className="text-sm font-semibold text-gray-900">Classify members</h3>
      <p className="text-xs text-gray-500 mt-0.5">
        A member can fill more than one slot. Suggestions come from their title, company and industry. Check them before saving.
      </p>

      <div className="mt-3 flex flex-wrap items-center gap-2">
        {(['needs', 'all'] as const).map(t => (
          <button
            key={t}
            type="button"
            onClick={() => setTab(t)}
            className={cn('rounded-full px-3 py-1.5 text-xs font-semibold',
              tab === t ? 'bg-green-900 text-white' : 'bg-gray-100 text-gray-600 hover:bg-gray-200')}
          >
            {t === 'needs' ? `Needs classifying (${needs.length})` : `All members (${members.length})`}
          </button>
        ))}
        <input
          type="search"
          value={query}
          onChange={e => setQuery(e.target.value)}
          placeholder="Search by name, title or company"
          className="ml-auto w-full sm:w-64 rounded-xl border border-gray-200 px-3 py-1.5 text-sm"
        />
      </div>

      {list.length === 0 ? (
        <p className="mt-4 text-sm text-gray-500">{tab === 'needs' ? 'Everyone is classified.' : 'No members match.'}</p>
      ) : (
        <ul className="mt-3 divide-y divide-gray-100">
          {list.map(m => (
            <li key={m.id} className="py-3">
              <button type="button" onClick={() => setOpenId(openId === m.id ? null : m.id)} className="w-full text-left">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="text-sm font-medium text-gray-900">{m.name || m.email || 'Unnamed member'}</div>
                    <div className="text-xs text-gray-500 truncate">
                      {[m.title, m.company, m.industry].filter(Boolean).join(' · ') || 'No title, company or industry on their profile'}
                    </div>
                    {m.slotIds.length > 0 && (
                      <div className="mt-1 flex flex-wrap gap-1">
                        {m.slotIds.map(id => (
                          <span key={id} className="rounded-full bg-green-50 px-2 py-0.5 text-[11px] text-green-800">{slotName.get(id)}</span>
                        ))}
                      </div>
                    )}
                  </div>
                  <span className="text-xs text-green-700 flex-shrink-0">{openId === m.id ? 'Close' : m.needsClassifying ? 'Classify' : 'Change'}</span>
                </div>
              </button>
              {openId === m.id && (
                <ClassifyForm
                  member={m}
                  communityId={communityId}
                  slots={slots}
                  levels={levels}
                  stages={stages}
                  onDone={() => { setOpenId(null); onSaved() }}
                />
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  )
})

export default ClassifyMembers

function ClassifyForm({ member, communityId, slots, levels, stages, onDone }: {
  member: InsightsMember
  communityId: string
  slots: MixSlot[]
  levels: { value: Level; label: string; hint: string }[]
  stages: { value: Stage; label: string }[]
  onDone: () => void
}) {
  // A member never classified starts from the suggestions; anyone else from
  // what was saved, with a missing level or stage filled from the suggestion.
  const fresh = member.slotIds.length === 0 && !member.level && !member.stage
  const [chosen, setChosen] = useState<Set<string>>(new Set(fresh ? member.suggested.slotIds : member.slotIds))
  const [level, setLevel] = useState<Level | null>(member.level ?? member.suggested.level)
  const [stage, setStage] = useState<Stage | null>(member.stage ?? member.suggested.stage)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const byCategory = useMemo(() => {
    const groups: { name: string; slots: MixSlot[] }[] = []
    for (const s of [...slots].sort((a, b) => a.sortOrder - b.sortOrder)) {
      let g = groups.find(x => x.name === s.category)
      if (!g) { g = { name: s.category, slots: [] }; groups.push(g) }
      g.slots.push(s)
    }
    return groups
  }, [slots])

  const toggle = (id: string) => setChosen(prev => {
    const next = new Set(prev)
    if (next.has(id)) next.delete(id); else next.add(id)
    return next
  })

  async function save() {
    setSaving(true)
    setError(null)
    try {
      const res = await fetch(`/api/insights/members/${member.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ communityId, slotIds: Array.from(chosen), level, stage }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(json.error ?? 'Could not save')
      onDone()
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not save')
    } finally {
      setSaving(false)
    }
  }

  const chip = (on: boolean) => cn('rounded-full border px-2.5 py-1 text-xs transition-colors',
    on ? 'border-green-900 bg-green-900 text-white' : 'border-gray-200 bg-white text-gray-700 hover:border-gray-400')

  return (
    <div className="mt-3 space-y-4 rounded-xl bg-gray-50 p-3 sm:p-4">
      <div>
        <div className="text-xs font-semibold text-gray-700 mb-2">Slots</div>
        <div className="space-y-2">
          {byCategory.map(g => (
            <div key={g.name}>
              <div className="text-[11px] uppercase tracking-wide text-gray-400 mb-1">{g.name}</div>
              <div className="flex flex-wrap gap-1.5">
                {g.slots.map(s => (
                  <button key={s.id} type="button" onClick={() => toggle(s.id)} className={chip(chosen.has(s.id))} aria-pressed={chosen.has(s.id)}>
                    {s.name}
                  </button>
                ))}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div>
        <div className="text-xs font-semibold text-gray-700 mb-2">Level</div>
        <div className="flex flex-wrap gap-1.5">
          {levels.map(l => (
            <button key={l.value} type="button" title={l.hint} onClick={() => setLevel(level === l.value ? null : l.value)} className={chip(level === l.value)} aria-pressed={level === l.value}>
              {l.label}
            </button>
          ))}
        </div>
      </div>

      <div>
        <div className="text-xs font-semibold text-gray-700 mb-2">Company stage</div>
        <div className="flex flex-wrap gap-1.5">
          {stages.map(s => (
            <button key={s.value} type="button" onClick={() => setStage(stage === s.value ? null : s.value)} className={chip(stage === s.value)} aria-pressed={stage === s.value}>
              {s.label}
            </button>
          ))}
        </div>
      </div>

      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex justify-end">
        <button
          type="button"
          disabled={saving}
          onClick={() => void save()}
          className="rounded-lg bg-green-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
      </div>
    </div>
  )
}
