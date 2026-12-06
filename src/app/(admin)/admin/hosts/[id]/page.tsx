'use client'

// Admin host detail: the venues they host at, credit summary, ledger history,
// and a manual adjustment.

import { useState, useEffect, useCallback } from 'react'
import { useParams } from 'next/navigation'
import Link from 'next/link'
import { AdminPageHeader, StatCard, AdminCard, Badge } from '@/components/admin/AdminUI'
import { errorMessage } from '@/lib/errors/error-message'
import { summariseDates } from '@/lib/utils'
import type { CreditEntry, CreditSummary, CreditKind, CreditPurpose } from '@/types'

const fmtMoney = (n: number) =>
  n.toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: 2, maximumFractionDigits: 2 })

const fmtDate = (d: string) =>
  new Date(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' })

const KIND_META: Record<CreditKind, { label: string; colour: 'green' | 'gray' | 'blue' }> = {
  earned:   { label: 'Earned',   colour: 'green' },
  redeemed: { label: 'Redeemed', colour: 'gray' },
  adjusted: { label: 'Adjusted', colour: 'blue' },
}

const PURPOSE_LABEL: Record<CreditPurpose, string> = {
  golf:       'Toward golf',
  membership: 'Toward membership',
}

interface HostDetail {
  id: string
  name: string
  status: string
  member?: { first_name: string; last_name: string; email: string } | null
}

export default function AdminHostDetailPage() {
  const params = useParams()
  const id = String(params?.id ?? '')

  const [host, setHost] = useState<HostDetail | null>(null)
  const [summary, setSummary] = useState<CreditSummary | null>(null)
  const [entries, setEntries] = useState<CreditEntry[]>([])
  const [loading, setLoading] = useState(true)
  const [toast, setToast] = useState<{ msg: string; ok: boolean } | null>(null)

  const showToast = useCallback((msg: string, ok = true) => {
    setToast({ msg, ok }); setTimeout(() => setToast(null), 3500)
  }, [])

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/admin/hosts/${id}/credits`)
      const json = await res.json().catch(() => ({}))
      if (res.ok) { setHost(json.host); setSummary(json.summary); setEntries(json.entries ?? []) }
      else showToast(errorMessage(json, 'Failed to load host.'), false)
    } catch {
      showToast('Failed to load host.', false)
    } finally {
      // Must run even on a throw, or the page stays on "Loading…" forever.
      setLoading(false)
    }
  }, [id, showToast])

  useEffect(() => {
    if (!id) { setLoading(false); return }
    load()
  }, [id, load])

  const memberName = host?.member ? `${host.member.first_name} ${host.member.last_name}`.trim() : ''

  return (
    <div className="p-4 sm:p-8 max-w-3xl mx-auto">
      <Link href="/admin/hosts" className="text-xs text-gray-400 hover:text-gray-600">← All hosts</Link>

      {loading ? (
        <div className="py-16 text-center text-sm text-gray-400">Loading…</div>
      ) : !host ? (
        <div className="py-16 text-center text-sm text-red-500">Host not found.</div>
      ) : (
        <>
          <AdminPageHeader title={host.name} description={memberName ? `${memberName} · ${host.member?.email}` : host.member?.email} />

          {/* Same three cards as the host's own wallet, and the same phone
              problem — Available takes its own row until there's room. */}
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 mb-6">
            <StatCard label="Earned"    value={fmtMoney(summary?.earned ?? 0)}   sub="Approved" colour="green" />
            <StatCard label="Redeemed"  value={fmtMoney(summary?.redeemed ?? 0)} sub="Spent"    colour="gray" />
            <div className="col-span-2 sm:col-span-1">
              <StatCard label="Available" value={fmtMoney(summary?.balance ?? 0)} sub="Balance" colour="gold" large />
            </div>
          </div>

          {/* AdminCard carries no margin of its own — stacked panels need the
              gap from their container, or they render edge to edge as one
              undifferentiated block. */}
          <div className="space-y-6">
          <VenuesCard hostId={id} onDone={(msg) => showToast(msg)} onError={(msg) => showToast(msg, false)} />

          <RoundsCard hostId={id} onError={(msg) => showToast(msg, false)} />

          <AdjustCard hostId={id} onDone={(msg) => { showToast(msg); load() }} onError={(msg) => showToast(msg, false)} />

          <AdminCard title="Ledger">
            {entries.length === 0 ? (
              <p className="text-sm text-gray-400 italic py-6 text-center">No credit activity yet.</p>
            ) : (
              <div className="divide-y divide-gray-50">
                {entries.map(e => {
                  const meta = KIND_META[e.kind]
                  const positive = Number(e.amount) >= 0
                  return (
                    <div key={e.id} className="py-3 flex items-center justify-between gap-3">
                      <div className="min-w-0">
                        <div className="flex items-center gap-2">
                          <Badge label={meta.label} colour={meta.colour} />
                          {/* What a redemption is meant to buy — the admin has
                              to settle it, so it belongs on the row. */}
                          {e.purpose && (
                            <span className="text-xs font-medium text-gray-600">{PURPOSE_LABEL[e.purpose]}</span>
                          )}
                          <span className="text-xs text-gray-400">{fmtDate(e.created_at)}</span>
                        </div>
                        {e.note && <p className="text-xs text-gray-500 mt-1 truncate">{e.note}</p>}
                      </div>
                      <span className={`text-sm font-medium flex-shrink-0 ${positive ? 'text-green-700' : 'text-gray-500'}`}>
                        {positive ? '+' : '−'}{fmtMoney(Math.abs(Number(e.amount)))}
                      </span>
                    </div>
                  )
                })}
              </div>
            )}
          </AdminCard>
          </div>
        </>
      )}

      {toast && (
        <div className={`fixed top-6 right-6 z-[60] px-4 py-3 rounded-xl shadow-lg text-sm font-medium ${toast.ok ? 'bg-green-900 text-white' : 'bg-red-600 text-white'}`}>
          {toast.msg}
        </div>
      )}
    </div>
  )
}

// ---- Venues -------------------------------------------------
// Where this host hosts. The GHL host tag grants the role and no venue, so
// this is the other half: it puts them in the host list on Admin → Calendar
// for events at these venues.

interface VenueChoice {
  id: string
  name: string
  city: string | null
  active?: boolean
  approval_status: string
  community_id?: string | null
}

function VenuesCard({ hostId, onDone, onError }: {
  hostId: string
  onDone: (msg: string) => void
  onError: (msg: string) => void
}) {
  const [venues, setVenues] = useState<VenueChoice[]>([])
  const [saved, setSaved] = useState<string[]>([])
  const [picked, setPicked] = useState<string[]>([])
  const [unrestricted, setUnrestricted] = useState(false)
  // From their GHL host tag (host-san diego); null: the old 'host' tag, no community.
  const [communityNames, setCommunityNames] = useState<string[] | null>(null)
  const [loading, setLoading] = useState(true)
  const [failed, setFailed] = useState(false)
  const [saving, setSaving] = useState(false)

  useEffect(() => {
    let cancelled = false
    const read = async (path: string) => {
      const r = await fetch(path)
      const json = await r.json().catch(() => ({}))
      if (!r.ok) throw new Error(errorMessage(json, 'Failed to load venues.'))
      return json
    }
    Promise.all([read('/api/admin/courses'), read(`/api/admin/hosts/${hostId}/venues`)])
      .then(([all, mine]) => {
        if (cancelled) return
        const granted = (mine.venues as VenueChoice[]).map(v => v.id)
        // What can be granted, as the route decides it, plus anything already
        // granted that no longer could be, so saving never drops it unseen.
        // Only venues in the community their host tag names.
        const inCommunity = (c: VenueChoice) =>
          mine.community_ids == null || (mine.community_ids as string[]).includes(c.community_id ?? '')
        const list = (all.courses as VenueChoice[]).filter(c =>
          granted.includes(c.id) || (c.active !== false && ['active', 'pending'].includes(c.approval_status) && inCommunity(c)),
        )
        setCommunityNames(mine.community_ids == null ? null : (mine.community_names as string[]))
        setVenues(list.sort((a, b) => a.name.localeCompare(b.name)))
        setSaved(granted)
        setPicked(granted)
        setUnrestricted(mine.venues_unrestricted === true)
      })
      .catch((e: Error) => { if (!cancelled) { setFailed(true); onError(e.message) } })
      .finally(() => { if (!cancelled) setLoading(false) })
    return () => { cancelled = true }
    // onError is recreated each render by the parent; refetching on it would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId])

  const changed = picked.length !== saved.length || picked.some(v => !saved.includes(v))

  async function save() {
    if (saving) return
    setSaving(true)
    try {
      const res = await fetch(`/api/admin/hosts/${hostId}/venues`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ course_ids: picked }),
      })
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { onError(errorMessage(json, 'Could not save the venues.')); return }
      setSaved(picked)
      onDone('Venues saved.')
    } catch {
      onError('Could not save the venues.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <AdminCard title="Venues they host at">
      {loading ? (
        <p className="text-sm text-gray-400 py-6 text-center">Loading…</p>
      ) : failed ? (
        <p className="text-sm text-red-500 py-6 text-center">Could not load the venues. Refresh the page to try again.</p>
      ) : (
        <>
          <p className="text-xs text-gray-500 mb-3">
            They can be picked as the host of calendar events at these venues.
            {communityNames === null
              ? ' Their GHL tag is the old “host”, which names no community: change it to host-<community>, e.g. host-san diego.'
              : communityNames.length
                ? ` Venues in ${communityNames.join(' and ')}, from their host tag in GHL.`
                : ' Their host tag names a community the app doesn’t have yet.'}
            {saved.length === 0 && !unrestricted && ' None yet: a host tag in GHL doesn’t give them one.'}
            {unrestricted && ' They may list old-style rounds anywhere, but the calendar only goes by the venues ticked here.'}
          </p>
          <div className="space-y-1 max-h-72 overflow-y-auto">
            {venues.map(v => (
              <label key={v.id} className="flex items-center gap-3 rounded-lg px-2 py-1.5 cursor-pointer hover:bg-gray-50">
                <input
                  type="checkbox"
                  className="h-4 w-4 rounded border-gray-300"
                  checked={picked.includes(v.id)}
                  onChange={e => setPicked(p => e.target.checked ? [...p, v.id] : p.filter(id => id !== v.id))}
                />
                <span className="text-sm text-gray-800">{v.name}</span>
                {v.city && <span className="text-xs text-gray-400">{v.city}</span>}
                {v.approval_status === 'pending' && <Badge label="Pending" colour="yellow" />}
              </label>
            ))}
          </div>
          <button onClick={save} disabled={saving || !changed} className="btn btn-sm bg-green-900 text-white disabled:opacity-50 mt-3">
            {saving ? 'Saving…' : 'Save venues'}
          </button>
        </>
      )}
    </AdminCard>
  )
}

// ---- Rounds -------------------------------------------------
// What this host has actually put on, by venue. The page could show what they'd
// earned and which clubs they were allowed to list at, but not which dates they
// were running — which meant leaving for the hosted-events queue and filtering
// it, or asking the database.

interface HostVenueRounds {
  courseId: string
  name: string
  city: string | null
  approvalStatus: string
  events: {
    id: string
    date: string
    teeTime: string | null
    spots: number
    rate: number
    status: string
  }[]
}

// The statuses worth separating on this card. A host's rounds are mostly
// upcoming or done; the two that need saying are "waiting on us" and "gone".
const ROUND_STATUS: Record<string, { label: string; colour: 'green' | 'yellow' | 'gray' | 'red' }> = {
  pending_approval:        { label: 'Awaiting approval', colour: 'yellow' },
  upcoming:                { label: 'Live',              colour: 'green'  },
  completed:               { label: 'Completed',         colour: 'gray'   },
  pending_credit_approval: { label: 'Proof in review',   colour: 'yellow' },
  credits_awarded:         { label: 'Credited',          colour: 'green'  },
  cancelled:               { label: 'Cancelled',         colour: 'red'    },
}

function RoundsCard({ hostId, onError }: { hostId: string; onError: (msg: string) => void }) {
  const [venues, setVenues] = useState<HostVenueRounds[]>([])
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false
    fetch(`/api/admin/hosts/${hostId}/events`)
      .then(async r => {
        const json = await r.json().catch(() => ({}))
        if (!r.ok) throw new Error(errorMessage(json, 'Failed to load rounds.'))
        return json
      })
      .then(json => {
        if (!cancelled) setVenues(Array.isArray(json.venues) ? json.venues : [])
      })
      .catch((e: Error) => {
        if (!cancelled) onError(e.message)
      })
      .finally(() => {
        if (!cancelled) setLoading(false)
      })
    return () => {
      cancelled = true
    }
    // onError is recreated each render by the parent; refetching on it would loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hostId])

  const totalRounds = venues.reduce((n, v) => n + v.events.length, 0)

  return (
    <AdminCard title={totalRounds ? `Rounds (${totalRounds})` : 'Rounds'}>
      {loading ? (
        <p className="text-sm text-gray-400 py-6 text-center">Loading…</p>
      ) : venues.length === 0 ? (
        <p className="text-sm text-gray-400 italic py-6 text-center">
          This host hasn&apos;t listed any rounds yet.
        </p>
      ) : (
        <div className="divide-y divide-gray-50">
          {venues.map(venue => {
            // Grouped by status inside the venue, so "which dates are live here"
            // and "which are still waiting on us" are each one line rather than
            // a list the reader has to sort in their head.
            const byStatus = new Map<string, string[]>()
            for (const e of venue.events) {
              byStatus.set(e.status, [...(byStatus.get(e.status) ?? []), e.date])
            }

            return (
              <div key={venue.courseId} className="py-3">
                <div className="flex items-center gap-2 flex-wrap">
                  <p className="text-sm font-medium text-gray-900">{venue.name}</p>
                  {venue.city && <span className="text-xs text-gray-400">{venue.city}</span>}
                  {venue.approvalStatus === 'pending' && (
                    <Badge label="Venue pending" colour="yellow" />
                  )}
                </div>

                <div className="mt-1.5 space-y-1">
                  {Array.from(byStatus.entries()).map(([status, dates]) => {
                    const meta = ROUND_STATUS[status] ?? { label: status, colour: 'gray' as const }
                    return (
                      <div key={status} className="flex items-start gap-2">
                        <span className="flex-shrink-0 pt-0.5">
                          <Badge label={meta.label} colour={meta.colour} />
                        </span>
                        {/* Ranges, not thirty dates in a row — the same summary
                            the host saw when they picked them. */}
                        <p className="text-xs text-gray-600 leading-relaxed">
                          {summariseDates(dates)}
                        </p>
                      </div>
                    )
                  })}
                </div>
              </div>
            )
          })}
        </div>
      )}
    </AdminCard>
  )
}

// ---- Manual adjustment -------------------------------------

function AdjustCard({ hostId, onDone, onError }: {
  hostId: string
  onDone: (msg: string) => void
  onError: (msg: string) => void
}) {
  const [amount, setAmount] = useState('')
  const [note, setNote] = useState('')
  const [submitting, setSubmitting] = useState(false)

  async function submit() {
    if (submitting) return
    const amt = Number(amount)
    if (!Number.isFinite(amt) || amt === 0) { onError('Enter a non-zero amount (negative to deduct).'); return }
    setSubmitting(true)
    const res = await fetch(`/api/admin/hosts/${hostId}/credits`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ amount: amt, note: note.trim() || undefined }),
    })
    const json = await res.json().catch(() => ({}))
    setSubmitting(false)
    if (!res.ok) { onError(json.error ?? 'Could not adjust.'); return }
    setAmount(''); setNote('')
    onDone('Adjustment recorded.')
  }

  const field = 'w-full px-3 py-2 text-sm rounded-xl border border-gray-200 focus:border-green-700 outline-none transition-colors bg-white'

  return (
    <AdminCard title="Manual adjustment">
      <p className="text-xs text-gray-500 mb-3">Add or deduct credit outside the normal earn/redeem flow. Use a negative amount to deduct.</p>
      <div className="flex flex-col sm:flex-row gap-2">
        <div className="relative sm:w-36">
          <span className="absolute left-3 top-1/2 -translate-y-1/2 text-sm text-gray-400">$</span>
          <input type="number" step="0.01" className={`${field} pl-7`} placeholder="0.00" value={amount} onChange={e => setAmount(e.target.value)} />
        </div>
        <input className={`${field} flex-1`} placeholder="Reason (recorded on the ledger)" value={note} onChange={e => setNote(e.target.value)} />
        <button onClick={submit} disabled={submitting || !amount} className="btn btn-sm bg-green-900 text-white disabled:opacity-50">
          {submitting ? 'Saving…' : 'Apply'}
        </button>
      </div>
    </AdminCard>
  )
}
