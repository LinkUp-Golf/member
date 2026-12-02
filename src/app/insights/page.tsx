'use client'

// /insights — the business dashboard. First widget: Community Mix (Greg,
// 2026-12-02), a community's members against the mix planned for it, so
// recruiting goes to the slots that need people. Admins also classify members,
// edit targets and choose who else may see the dashboard.

import { useCallback, useEffect, useRef, useState } from 'react'
import CommunityMix, { useTargetEdits } from '@/components/insights/CommunityMix'
import ClassifyMembers from '@/components/insights/ClassifyMembers'
import DashboardViewers from '@/components/insights/DashboardViewers'
import type { InsightsResponse } from '@/components/insights/types'

export default function InsightsPage() {
  const [communityId, setCommunityId] = useState<string | null>(null)
  const [data, setData] = useState<InsightsResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const [settings, setSettings] = useState({ decisionMakerMin: 60, startupMax: 30, enterpriseMax: 30 })
  const [saving, setSaving] = useState(false)
  const { edits, setEdit, reset } = useTargetEdits()
  const classifyRef = useRef<HTMLElement>(null)

  const load = useCallback(async (quiet = false) => {
    if (!quiet) setLoading(true)
    try {
      const res = await fetch(`/api/insights${communityId ? `?communityId=${encodeURIComponent(communityId)}` : ''}`)
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Could not load the dashboard')
      setData(json)
      if (json.community) {
        setSettings({
          decisionMakerMin: json.community.decisionMakerMin,
          startupMax: json.community.startupMax,
          enterpriseMax: json.community.enterpriseMax,
        })
      }
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load the dashboard')
    } finally {
      setLoading(false)
    }
  }, [communityId])

  useEffect(() => { void load() }, [load])

  async function saveTargets() {
    if (!data?.community) return
    setSaving(true)
    const res = await fetch('/api/insights/slots', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        communityId: data.community.id,
        slots: Object.entries(edits).map(([id, e]) => ({ id, ...e })),
        settings,
      }),
    })
    const json = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) { setError(json.error ?? 'Could not save the targets'); return }
    reset()
    setEditing(false)
    void load(true)
  }

  const percentInput = (key: keyof typeof settings, label: string) => (
    <label className="flex items-center gap-2 text-xs text-gray-600">
      {label}
      <input
        type="number"
        min={0}
        max={100}
        value={settings[key]}
        onChange={e => setSettings(s => ({ ...s, [key]: Math.min(100, Math.max(0, Math.floor(Number(e.target.value) || 0))) }))}
        className="w-16 rounded-lg border border-gray-200 px-2 py-1 text-sm tabular-nums"
      />
      %
    </label>
  )

  return (
    <div className="p-4 sm:p-8 space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl sm:text-2xl font-semibold text-gray-900">Community Mix</h1>
          <p className="text-sm text-gray-500 mt-1">
            Members against the mix planned for the community. Balance matters more than exact numbers.
          </p>
        </div>
        <div className="flex items-center gap-2">
          {data && data.communities.length > 1 && (
            <select
              value={data.community?.id ?? ''}
              onChange={e => { setCommunityId(e.target.value); reset(); setEditing(false) }}
              className="rounded-xl border border-gray-200 bg-white px-3 py-2 text-sm"
              aria-label="Community"
            >
              {data.communities.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
            </select>
          )}
          {data?.isAdmin && data.mix && !editing && (
            <button type="button" onClick={() => setEditing(true)} className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-700 hover:border-gray-400">
              Edit targets
            </button>
          )}
        </div>
      </div>

      {editing && (
        <div className="sticky top-0 z-10 rounded-2xl border border-green-200 bg-green-50 p-3 sm:p-4 flex flex-wrap items-center gap-3">
          {percentInput('decisionMakerMin', 'Decision-makers at least')}
          {percentInput('startupMax', 'Startups at most')}
          {percentInput('enterpriseMax', 'Large enterprises at most')}
          <div className="ml-auto flex gap-2">
            <button type="button" onClick={() => { reset(); setEditing(false); void load(true) }} className="rounded-lg px-3 py-2 text-sm text-gray-600">
              Cancel
            </button>
            <button type="button" disabled={saving} onClick={() => void saveTargets()} className="rounded-lg bg-green-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
              {saving ? 'Saving…' : 'Save targets'}
            </button>
          </div>
        </div>
      )}

      {loading ? (
        <p className="text-sm text-gray-400">Loading…</p>
      ) : error ? (
        <div className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}{' '}
          <button type="button" className="underline" onClick={() => void load()}>Try again</button>
        </div>
      ) : !data?.community || !data.mix ? (
        <p className="text-sm text-gray-500">No communities yet.</p>
      ) : (
        <>
          {data.mix.categories.length === 0 ? (
            <p className="text-sm text-gray-500">{data.community.name} has no slots planned yet.</p>
          ) : (
            <CommunityMix
              community={data.community}
              mix={data.mix}
              levels={data.levels}
              stages={data.stages}
              isAdmin={data.isAdmin}
              editing={editing}
              edits={edits}
              onEdit={setEdit}
              onShowClassifying={() => classifyRef.current?.scrollIntoView({ behavior: 'smooth' })}
            />
          )}

          {data.isAdmin && data.members && data.slots && (
            <ClassifyMembers
              ref={classifyRef}
              communityId={data.community.id}
              members={data.members}
              slots={data.slots}
              levels={data.levels}
              stages={data.stages}
              onSaved={() => void load(true)}
            />
          )}

          {data.isAdmin && <DashboardViewers />}
        </>
      )}
    </div>
  )
}
