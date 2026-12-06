'use client'

// Admin → Communities: the regions (San Diego; Riverside and Orange County
// next, Greg 2026-12-05). Add one, set the GHL membership tag that puts a
// member in it, and move venues between them. Members see one community at a
// time and start on their own (useCommunity); any member may join any
// community's events.
//
// There is no Captain since the host model (2026-12-06). The Captain version
// of this screen is the git tag captain-model.

import { useCallback, useEffect, useState } from 'react'
import { AdminPageHeader, AdminButton } from '@/components/admin/AdminUI'

interface CommunityRow {
  id: string
  name: string
  slug: string
  timezone: string
  membership_tag: string | null
  active: boolean
}
interface VenueOption { id: string; name: string; community_id: string | null }

const input = 'mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-sm text-gray-800 focus:border-green-600 focus:outline-none'

export default function AdminCommunitiesPage() {
  const [communities, setCommunities] = useState<CommunityRow[]>([])
  const [venues, setVenues] = useState<VenueOption[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/admin/communities')
      const json = await res.json()
      if (!res.ok) throw new Error(json.error ?? 'Could not load communities')
      setCommunities(json.communities)
      setVenues(json.venues)
      setError(null)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Could not load communities')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { void load() }, [load])

  function showToast(msg: string, ok: boolean) {
    setToast({ msg, ok })
    setTimeout(() => setToast(null), 3000)
  }

  async function save(id: string, patch: Partial<CommunityRow>): Promise<boolean> {
    const res = await fetch(`/api/admin/communities/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { showToast(json.error ?? 'Could not save', false); return false }
    setCommunities(cs => cs.map(c => (c.id === id ? json.community : c)))
    showToast('Saved', true)
    return true
  }

  async function create(patch: Partial<CommunityRow>): Promise<boolean> {
    const res = await fetch('/api/admin/communities', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) { showToast(json.error ?? 'Could not add it', false); return false }
    setCommunities(cs => [...cs, json.community].sort((a, b) => a.name.localeCompare(b.name)))
    showToast(`${json.community.name} added`, true)
    return true
  }

  async function moveVenue(venueId: string, communityId: string) {
    const res = await fetch(`/api/admin/courses/${venueId}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ community_id: communityId || null }),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) return showToast(json.error ?? 'Could not move the venue', false)
    setVenues(vs => vs.map(v => (v.id === venueId ? { ...v, community_id: communityId || null } : v)))
    showToast('Venue moved', true)
  }

  const unassigned = venues.filter(v => !v.community_id)

  return (
    <div className="p-4 sm:p-8">
      <AdminPageHeader
        title="Communities"
        description="Members see one community at a time, starting with their own, and can switch. Any member may join any community's events."
      />

      {toast && (
        <div role="status" className={`fixed top-6 right-6 z-50 px-4 py-3 rounded-xl shadow-lg text-sm font-medium ${toast.ok ? 'bg-green-900 text-white' : 'bg-red-600 text-white'}`}>
          {toast.msg}
        </div>
      )}

      {loading ? (
        <p className="text-sm text-gray-400">Loading…</p>
      ) : error ? (
        <div className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error}{' '}
          <button type="button" className="underline" onClick={() => void load()}>Try again</button>
        </div>
      ) : (
        <div className="space-y-4 max-w-2xl">
          {communities.map(c => (
            <CommunityCard
              key={c.id}
              community={c}
              communities={communities}
              venues={venues.filter(v => v.community_id === c.id)}
              onSave={patch => save(c.id, patch)}
              onMoveVenue={moveVenue}
            />
          ))}
          {unassigned.length > 0 && (
            <div className="rounded-2xl border border-amber-100 bg-amber-50 p-5">
              <h2 className="text-sm font-semibold text-amber-900">Venues in no community</h2>
              <p className="mt-1 text-xs text-amber-800">Their events show in every community. Move each to its own.</p>
              <VenueList venues={unassigned} communities={communities} onMove={moveVenue} />
            </div>
          )}
          <NewCommunity onCreate={create} />
        </div>
      )}
    </div>
  )
}

function VenueList({ venues, communities, onMove }: {
  venues: VenueOption[]
  communities: CommunityRow[]
  onMove: (venueId: string, communityId: string) => Promise<void> | void
}) {
  if (venues.length === 0) return <p className="mt-2 text-sm text-gray-400">No venues yet.</p>
  return (
    <ul className="mt-2 divide-y divide-gray-100">
      {venues.map(v => (
        <li key={v.id} className="flex items-center justify-between gap-3 py-2">
          <span className="text-sm text-gray-800">{v.name}</span>
          <select
            aria-label={`Community for ${v.name}`}
            className="rounded-lg border border-gray-200 bg-white px-2 py-1 text-xs text-gray-700"
            value={v.community_id ?? ''}
            onChange={e => void onMove(v.id, e.target.value)}
          >
            <option value="">No community</option>
            {communities.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}
          </select>
        </li>
      ))}
    </ul>
  )
}

function CommunityCard({ community, communities, venues, onSave, onMoveVenue }: {
  community: CommunityRow
  communities: CommunityRow[]
  venues: VenueOption[]
  onSave: (patch: Partial<CommunityRow>) => Promise<boolean>
  onMoveVenue: (venueId: string, communityId: string) => Promise<void>
}) {
  const [name, setName] = useState(community.name)
  const [tag, setTag] = useState(community.membership_tag ?? '')
  const [timezone, setTimezone] = useState(community.timezone)
  const [saving, setSaving] = useState(false)
  const dirty = name !== community.name || tag !== (community.membership_tag ?? '') || timezone !== community.timezone

  return (
    <div className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-semibold text-gray-900">{community.name}</h2>
        {!community.active && <span className="text-xs font-medium text-gray-400">Hidden from members</span>}
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-3">
        <label className="block">
          <span className="text-sm font-medium text-gray-700">Name</span>
          <input className={input} value={name} onChange={e => setName(e.target.value)} />
        </label>
        <label className="block">
          <span className="text-sm font-medium text-gray-700">GHL membership tag</span>
          <input className={input} value={tag} placeholder="member-active-SD" onChange={e => setTag(e.target.value)} />
        </label>
        <label className="block">
          <span className="text-sm font-medium text-gray-700">Timezone</span>
          <input className={input} value={timezone} onChange={e => setTimezone(e.target.value)} />
        </label>
      </div>

      <div className="mt-4">
        <p className="text-sm font-medium text-gray-700">Venues</p>
        <VenueList venues={venues} communities={communities} onMove={onMoveVenue} />
      </div>

      <div className="mt-4 flex items-center justify-between gap-3">
        <button
          type="button"
          className="text-xs font-medium text-gray-500 underline hover:text-gray-800"
          onClick={() => void onSave({ active: !community.active })}
        >
          {community.active ? 'Hide from members' : 'Show to members'}
        </button>
        <AdminButton
          label={saving ? 'Saving…' : 'Save'}
          disabled={!dirty || saving}
          onClick={() => {
            setSaving(true)
            void onSave({ name, membership_tag: tag, timezone }).finally(() => setSaving(false))
          }}
        />
      </div>
    </div>
  )
}

function NewCommunity({ onCreate }: { onCreate: (patch: Partial<CommunityRow>) => Promise<boolean> }) {
  const [name, setName] = useState('')
  const [tag, setTag] = useState('')
  const [busy, setBusy] = useState(false)
  return (
    <div className="rounded-2xl border border-dashed border-gray-200 bg-white p-5">
      <h2 className="text-sm font-semibold text-gray-900">Add a community</h2>
      <div className="mt-3 grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="text-sm font-medium text-gray-700">Name</span>
          <input className={input} value={name} placeholder="Orange County" onChange={e => setName(e.target.value)} />
        </label>
        <label className="block">
          <span className="text-sm font-medium text-gray-700">GHL membership tag</span>
          <input className={input} value={tag} placeholder="member-active-OC" onChange={e => setTag(e.target.value)} />
        </label>
      </div>
      <p className="mt-2 text-xs text-gray-500">
        Members join it once their GHL contact carries this tag, and its hosts carry host- and its name in lower case (e.g. host-orange county). The app must know both tags: ask for them to be added before the first member or host.
      </p>
      <div className="mt-3 flex justify-end">
        <AdminButton
          label={busy ? 'Adding…' : 'Add community'}
          disabled={busy || name.trim().length < 2}
          onClick={() => {
            setBusy(true)
            void onCreate({ name, membership_tag: tag, timezone: 'America/Los_Angeles' })
              .then(ok => { if (ok) { setName(''); setTag('') } })
              .finally(() => setBusy(false))
          }}
        />
      </div>
    </div>
  )
}
