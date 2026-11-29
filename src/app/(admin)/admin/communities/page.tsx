'use client'

// Admin → Communities: each community's Captain and Captain venue.
//
// Greg (2026-11-28): a Captain is appointed in the app, not by a GHL tag — the
// long-term aim is to run everything from here. Admins only. What a Captain may
// then do is src/lib/communities/permissions.ts.

import { useCallback, useEffect, useState } from 'react'
import { AdminPageHeader, AdminButton } from '@/components/admin/AdminUI'
import { nameOrEmail } from '@/lib/utils'

interface CommunityRow {
  id: string
  name: string
  slug: string
  timezone: string
  membership_tag: string | null
  captain_member_id: string | null
  captain_venue_id: string | null
  active: boolean
}
interface MemberOption { id: string; first_name: string | null; last_name: string | null; email: string | null }
interface VenueOption { id: string; name: string; community_id: string | null }

const memberLabel = (m: MemberOption) => nameOrEmail(`${m.first_name ?? ''} ${m.last_name ?? ''}`, m.email) || 'Unnamed member'

export default function AdminCommunitiesPage() {
  const [communities, setCommunities] = useState<CommunityRow[]>([])
  const [members, setMembers] = useState<MemberOption[]>([])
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
      setMembers(json.members)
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

  async function save(id: string, captain_member_id: string, captain_venue_id: string) {
    const res = await fetch(`/api/admin/communities/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ captain_member_id: captain_member_id || null, captain_venue_id: captain_venue_id || null }),
    })
    const json = await res.json().catch(() => ({}))
    if (!res.ok) return showToast(json.error ?? 'Could not save', false)
    setCommunities(cs => cs.map(c => (c.id === id ? json.community : c)))
    showToast('Saved', true)
  }

  return (
    <div className="p-4 sm:p-8">
      <AdminPageHeader
        title="Communities"
        description="Each community's Captain runs its members, venues, hosts and events."
      />

      {toast && (
        <div className={`fixed top-6 right-6 z-50 px-4 py-3 rounded-xl shadow-lg text-sm font-medium ${toast.ok ? 'bg-green-900 text-white' : 'bg-red-600 text-white'}`}>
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
      ) : communities.length === 0 ? (
        <p className="text-sm text-gray-500">No communities yet.</p>
      ) : (
        <div className="space-y-4 max-w-2xl">
          {communities.map(c => (
            <CommunityCard
              key={c.id}
              community={c}
              members={members}
              venues={venues.filter(v => v.community_id === c.id)}
              onSave={save}
            />
          ))}
        </div>
      )}
    </div>
  )
}

function CommunityCard({ community, members, venues, onSave }: {
  community: CommunityRow
  members: MemberOption[]
  venues: VenueOption[]
  onSave: (id: string, captain: string, venue: string) => Promise<void>
}) {
  const [captain, setCaptain] = useState(community.captain_member_id ?? '')
  const [venue, setVenue] = useState(community.captain_venue_id ?? '')
  const [saving, setSaving] = useState(false)
  const dirty = captain !== (community.captain_member_id ?? '') || venue !== (community.captain_venue_id ?? '')

  // A Captain who has since left the active list still shows by name.
  const captainMissing = !!community.captain_member_id && !members.some(m => m.id === community.captain_member_id)

  const select = 'mt-1 w-full rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-sm text-gray-800 focus:border-green-600 focus:outline-none'

  return (
    <div className="rounded-2xl border border-gray-100 bg-white p-5 shadow-sm">
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-lg font-semibold text-gray-900">{community.name}</h2>
        {community.membership_tag && (
          <span className="text-xs text-gray-400">GHL tag: {community.membership_tag}</span>
        )}
      </div>

      <div className="mt-4 grid gap-4 sm:grid-cols-2">
        <label className="block">
          <span className="text-sm font-medium text-gray-700">Captain</span>
          <select className={select} value={captain} onChange={e => setCaptain(e.target.value)}>
            <option value="">No Captain</option>
            {captainMissing && <option value={community.captain_member_id ?? ''}>Current Captain (not an active member)</option>}
            {members.map(m => (
              <option key={m.id} value={m.id}>{memberLabel(m)}</option>
            ))}
          </select>
        </label>
        <label className="block">
          <span className="text-sm font-medium text-gray-700">Captain venue</span>
          <select className={select} value={venue} onChange={e => setVenue(e.target.value)}>
            <option value="">No Captain venue</option>
            {venues.map(v => (
              <option key={v.id} value={v.id}>{v.name}</option>
            ))}
          </select>
        </label>
      </div>

      <div className="mt-4 flex justify-end">
        <AdminButton
          label={saving ? 'Saving…' : 'Save'}
          disabled={!dirty || saving}
          onClick={() => {
            setSaving(true)
            void onSave(community.id, captain, venue).finally(() => setSaving(false))
          }}
        />
      </div>
    </div>
  )
}
