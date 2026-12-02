'use client'

// Admins: who else may open the dashboard (dashboard-only viewers). A viewer
// signs in with the emailed code like anyone else, which needs a GHL contact
// for their address, and sees the dashboard without member names.

import { useCallback, useEffect, useState } from 'react'

interface Viewer { email: string; name: string | null; created_at: string }

export default function DashboardViewers() {
  const [viewers, setViewers] = useState<Viewer[]>([])
  const [email, setEmail] = useState('')
  const [name, setName] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    const res = await fetch('/api/insights/viewers')
    const json = await res.json().catch(() => ({}))
    if (res.ok) setViewers(json.viewers ?? [])
    else setError(json.error ?? 'Could not load viewers')
  }, [])

  useEffect(() => { void load() }, [load])

  async function add() {
    setBusy(true)
    setError(null)
    const res = await fetch('/api/insights/viewers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email, name }),
    })
    const json = await res.json().catch(() => ({}))
    setBusy(false)
    if (!res.ok) return setError(json.error ?? 'Could not add')
    setEmail('')
    setName('')
    void load()
  }

  async function remove(address: string) {
    setBusy(true)
    const res = await fetch(`/api/insights/viewers?email=${encodeURIComponent(address)}`, { method: 'DELETE' })
    setBusy(false)
    if (res.ok) setViewers(v => v.filter(x => x.email !== address))
    else setError('Could not remove')
  }

  const input = 'rounded-xl border border-gray-200 px-3 py-2 text-sm'

  return (
    <section className="rounded-2xl border border-gray-100 bg-white p-4 sm:p-5 shadow-sm">
      <h3 className="text-sm font-semibold text-gray-900">Dashboard-only viewers</h3>
      <p className="text-xs text-gray-500 mt-0.5">
        People who may see this dashboard and nothing else of the admin. They sign in at the app’s login page with their
        email address, which needs a contact in GHL. They see totals, never member names. Admins don’t need adding.
      </p>

      {viewers.length > 0 && (
        <ul className="mt-3 divide-y divide-gray-100">
          {viewers.map(v => (
            <li key={v.email} className="flex items-center justify-between gap-3 py-2">
              <span className="text-sm text-gray-800 min-w-0 truncate">
                {v.name ? <>{v.name} <span className="text-gray-500">· {v.email}</span></> : v.email}
              </span>
              <button type="button" disabled={busy} onClick={() => void remove(v.email)} className="text-xs text-red-600 hover:underline">
                Remove
              </button>
            </li>
          ))}
        </ul>
      )}

      <form
        className="mt-3 flex flex-col sm:flex-row gap-2"
        onSubmit={e => { e.preventDefault(); void add() }}
      >
        <input className={`${input} sm:flex-1`} type="email" required placeholder="Email address" value={email} onChange={e => setEmail(e.target.value)} />
        <input className={`${input} sm:w-48`} placeholder="Name (optional)" value={name} onChange={e => setName(e.target.value)} />
        <button type="submit" disabled={busy || !email.trim()} className="rounded-lg bg-green-900 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">
          Add
        </button>
      </form>
      {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
    </section>
  )
}
