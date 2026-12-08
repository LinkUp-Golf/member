'use client'

// The sign-up form for a partner's free month. Posts to /api/join/<partner>;
// on success it remembers the email for the sign-in page and sends her there.

import { useState } from 'react'
import Link from 'next/link'
import { formatDay } from '@/lib/partners/trial'
import { MEMBERSHIP_CHECKOUT_URL } from '@/lib/constants'

const FIELDS = [
  { name: 'first_name', label: 'First name', type: 'text', autoComplete: 'given-name' },
  { name: 'last_name', label: 'Last name', type: 'text', autoComplete: 'family-name' },
  { name: 'email', label: 'Email', type: 'email', autoComplete: 'email' },
  { name: 'phone', label: 'Mobile phone', type: 'tel', autoComplete: 'tel' },
  { name: 'code', label: 'Your code', type: 'text', autoComplete: 'off' },
] as const

type Values = Record<(typeof FIELDS)[number]['name'], string>

export default function TrialSignupForm({ partnerKey, partnerName }: { partnerKey: string; partnerName: string }) {
  const [values, setValues] = useState<Values>({ first_name: '', last_name: '', email: '', phone: '', code: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<{ message: string; code?: string } | null>(null)
  const [lastDay, setLastDay] = useState<string | null>(null)

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    setBusy(true)
    setError(null)
    try {
      const res = await fetch(`/api/join/${partnerKey}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(values),
      })
      const data = (await res.json().catch(() => ({}))) as { last_day?: string; error?: string; code?: string }
      if (!res.ok || !data.last_day) {
        setError({ message: data.error ?? 'Something went wrong. Please try again.', code: data.code })
        return
      }
      // The sign-in page starts from the last email used on this device.
      try { localStorage.setItem('linkup_last_email', values.email.trim().toLowerCase()) } catch {}
      setLastDay(data.last_day)
    } catch {
      setError({ message: 'We couldn’t reach LinkUp. Please check your connection and try again.' })
    } finally {
      setBusy(false)
    }
  }

  if (lastDay) {
    return (
      <div className="mt-6 text-center">
        <p className="text-base font-semibold" style={{ color: 'var(--color-green-900)' }}>You’re in!</p>
        <p className="text-sm mt-2 leading-relaxed" style={{ color: 'rgba(0,38,105,0.7)' }}>
          Your free month runs until {formatDay(lastDay)}. We’ve emailed you the details.
          Sign in with your email: we’ll send you a code, no password needed.
        </p>
        <Link
          href="/login"
          className="mt-5 block w-full py-3.5 rounded-2xl text-sm font-semibold"
          style={{ background: 'var(--color-green-900)', color: 'white' }}
        >
          Sign in
        </Link>
      </div>
    )
  }

  return (
    <form onSubmit={submit} className="mt-6 space-y-3" noValidate>
      {FIELDS.map(f => (
        <label key={f.name} className="block text-left">
          <span className="text-xs font-semibold" style={{ color: 'var(--color-green-900)' }}>{f.label}</span>
          <input
            name={f.name}
            type={f.type}
            autoComplete={f.autoComplete}
            required
            value={values[f.name]}
            onChange={e => { setValues(v => ({ ...v, [f.name]: e.target.value })); setError(null) }}
            className="mt-1 w-full rounded-xl border px-3 py-2.5 text-sm"
            style={{ borderColor: 'rgba(0,38,105,0.15)' }}
          />
        </label>
      ))}

      {error && (
        <div role="alert" className="text-sm rounded-xl px-3 py-2" style={{ background: '#FDECEC', color: '#9B1C1C' }}>
          {error.message}
          {(error.code === 'already_had_trial') && (
            <> <a href={MEMBERSHIP_CHECKOUT_URL} className="underline font-semibold">Become a member</a></>
          )}
          {(error.code === 'already_member') && (
            <> <Link href="/login" className="underline font-semibold">Sign in</Link></>
          )}
        </div>
      )}

      <button
        type="submit"
        disabled={busy}
        className="w-full py-3.5 rounded-2xl text-sm font-semibold disabled:opacity-60"
        style={{ background: 'var(--color-green-900)', color: 'white' }}
      >
        {busy ? 'Starting your month…' : 'Start my free month'}
      </button>

      <p className="text-[11px] leading-relaxed text-center" style={{ color: 'rgba(0,38,105,0.5)' }}>
        One free month per person. Your name, email, phone and the events you join are shared
        with {partnerName}. After your month you can become a member, or simply let it end.
      </p>
    </form>
  )
}
