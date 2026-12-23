'use client'

// The two halves of /update-card: open Stripe's card page, and say how it went.

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { Spinner } from '@/components/ui/Loading'
import { MEMBERSHIP_CHECKOUT_URL } from '@/lib/constants'
import type { CardResult } from '@/lib/billing/rules'

const RESULT: Record<CardResult, { title: string; body: string }> = {
  paid: { title: 'You’re all set', body: 'Your new card is saved and your missed payment went through. Thank you.' },
  saved: { title: 'Your new card is saved', body: 'We’ll use it for your membership from now on.' },
  declined: { title: 'Your payment still didn’t go through', body: 'We saved the card, but your bank didn’t approve the missed payment. You can pay it on Stripe’s page, with this card or another one.' },
  ended: { title: 'This membership has ended', body: 'It ended before the new card was saved, so nothing was charged. You can join again below.' },
}

const PRIMARY = 'mt-5 block w-full py-3.5 rounded-2xl text-sm font-semibold disabled:opacity-60'
const primary = { background: 'var(--color-green-900)', color: 'white' }

export default function UpdateCard({ token, sessionId }: { token: string | null; sessionId: string | null }) {
  const [busy, setBusy] = useState(!!sessionId)
  const [error, setError] = useState('')
  const [ended, setEnded] = useState(false)
  const [expired, setExpired] = useState(false)
  const [done, setDone] = useState<{ result: CardResult; payUrl: string | null } | null>(null)

  const post = useCallback(async (body: object) => {
    setBusy(true)
    setError('')
    try {
      const res = await fetch('/api/update-card', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      const json = await res.json().catch(() => ({}))
      if (res.ok && typeof json.url === 'string') { window.location.href = json.url; return }
      if (res.ok && json.result in RESULT) setDone(json)
      else { setError(json.error ?? 'Something went wrong. Please try again.'); setEnded(!!json.ended); setExpired(res.status === 400) }
    } catch {
      setError('We couldn’t reach LinkUp. Please check your connection and try again.')
    }
    setBusy(false)
  }, [])

  // Once, though React runs effects twice in development.
  const started = useRef(false)
  useEffect(() => {
    if (!sessionId || started.current) return
    started.current = true
    void post({ session_id: sessionId })
  }, [sessionId, post])

  const text = done ? RESULT[done.result]
    : sessionId ? { title: busy ? 'Saving your new card' : 'We couldn’t confirm your new card', body: busy ? 'This takes a few seconds. Please keep this page open.' : '' }
    : token ? { title: 'Update your card', body: 'Your last membership payment didn’t go through. Add a new card on Stripe’s secure page. It shows what will be charged before you save.' }
    : { title: 'Update your card', body: 'Sign in to the app and open More → Payments to change the card for your membership.' }

  return (
    <div aria-live="polite">
      <h1 className="font-sans font-black text-xl" style={{ color: 'var(--color-green-900)' }}>{text.title}</h1>
      {text.body && <p className="text-sm mt-2 leading-relaxed" style={{ color: 'rgba(0,38,105,0.7)' }}>{text.body}</p>}
      {error && <p role="alert" className="text-sm mt-4 rounded-xl px-3 py-2" style={{ background: '#FDECEC', color: '#9B1C1C' }}>{error}</p>}

      {sessionId && busy && <div className="flex justify-center mt-5"><Spinner className="w-5 h-5" /></div>}
      {sessionId && !busy && error && (
        <button type="button" onClick={() => post({ session_id: sessionId })} className={PRIMARY} style={primary}>Try again</button>
      )}
      {!sessionId && token && !ended && !expired && (
        <button type="button" disabled={busy} onClick={() => post({ token })} className={PRIMARY} style={primary}>
          {busy ? 'Opening Stripe…' : 'Update card'}
        </button>
      )}
      {done?.result === 'declined' && done.payUrl && (
        <a href={done.payUrl} className={PRIMARY} style={primary}>Pay now</a>
      )}
      {(ended || done?.result === 'ended') && (
        <a href={MEMBERSHIP_CHECKOUT_URL} className={PRIMARY} style={primary}>Join again</a>
      )}
      {(done || expired || (!token && !sessionId)) && (
        <Link href="/more/payments" className="mt-4 inline-block text-sm font-semibold underline underline-offset-2" style={{ color: 'var(--color-green-700)' }}>
          Open the app
        </Link>
      )}
    </div>
  )
}
