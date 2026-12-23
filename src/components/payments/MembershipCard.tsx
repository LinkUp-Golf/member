'use client'

// The membership payment on /more/payments: what's charged, to which card, and
// Update card, which opens Stripe's page. Nothing about the card is kept here.

import { useCallback, useEffect, useState } from 'react'
import { format } from 'date-fns'
import { Spinner } from '@/components/ui/Loading'
import { MEMBERSHIP_CHECKOUT_URL } from '@/lib/constants'
import { canUpdateCard, cardExpired, cardLabel, type MembershipBilling } from '@/lib/billing/rules'
import { dollars } from '@/lib/revenue/rules'

const day = (at: string) => format(new Date(at), 'MMMM d, yyyy')

function summary(b: MembershipBilling): string {
  switch (b.state) {
    case 'failing': return b.missed > 0
      ? `Your last payment of ${dollars(b.missed)} didn’t go through. Add a new card and we’ll take it then.`
      : 'Your last payment didn’t go through. Add a new card to keep your membership.'
    case 'paused': return 'Your payments are paused, so nothing is being charged.'
    case 'ended': return 'Your membership payments ended because your card didn’t go through. Join again to start a new one.'
    case 'active': return b.endsAt ? `Your membership ends ${day(b.endsAt)}.` : b.nextChargeAt ? `Next payment ${day(b.nextChargeAt)}.` : ''
    default: return 'We don’t see a monthly membership payment in your name. If you think there should be one, email info@linkup.golf.'
  }
}

export default function MembershipCard() {
  const [billing, setBilling] = useState<MembershipBilling | null>(null)
  const [error, setError] = useState('')
  const [opening, setOpening] = useState(false)

  const load = useCallback(async () => {
    setError('')
    try {
      const res = await fetch('/api/billing/card')
      const json = await res.json().catch(() => ({}))
      if (res.ok && json.billing) setBilling(json.billing)
      else setError(json.error ?? 'We couldn’t load your membership payment.')
    } catch {
      setError('Network error. Check your connection and try again.')
    }
  }, [])
  useEffect(() => { void load() }, [load])

  // Back from Stripe with the browser's back button: the page is restored as it was left.
  useEffect(() => {
    const onShow = (e: PageTransitionEvent) => { if (e.persisted) { setOpening(false); void load() } }
    window.addEventListener('pageshow', onShow)
    return () => window.removeEventListener('pageshow', onShow)
  }, [load])

  async function openStripe() {
    setOpening(true)
    setError('')
    try {
      const res = await fetch('/api/billing/card', { method: 'POST' })
      const json = await res.json().catch(() => ({}))
      if (res.ok && typeof json.url === 'string') { window.location.href = json.url; return }
      setError(json.error ?? 'We couldn’t open the card page. Try again.')
    } catch {
      setError('Network error. Check your connection and try again.')
    }
    setOpening(false)
  }

  const failing = billing?.state === 'failing'
  return (
    <section>
      <p className="section-label mb-3">Membership</p>
      <div className="card px-4 py-4 space-y-3">
        {!billing && !error && <div className="flex justify-center py-2"><Spinner className="w-5 h-5" /></div>}
        {billing && (
          <>
            {billing.state !== 'none' && billing.state !== 'ended' && (
              <div>
                <p className="text-sm font-semibold" style={{ color: 'var(--color-green-900)' }}>
                  {dollars(billing.amount)} a {billing.every}
                </p>
                {billing.card && (
                  <p className="text-xs mt-0.5" style={{ color: 'rgba(0,38,105,0.55)' }}>
                    {cardLabel(billing.card)}{cardExpired(billing.card, new Date()) ? ', expired' : `, expires ${billing.card.expMonth}/${billing.card.expYear}`}
                  </p>
                )}
              </div>
            )}
            <p className="text-sm" style={{ color: failing ? '#b91c1c' : 'rgba(0,38,105,0.6)' }}>{summary(billing)}</p>
            {canUpdateCard(billing.state) && (
              <button type="button" onClick={openStripe} disabled={opening} className="btn btn-primary btn-sm disabled:opacity-50">
                {opening ? 'Opening Stripe…' : 'Update card'}
              </button>
            )}
            {billing.state === 'ended' && <a href={MEMBERSHIP_CHECKOUT_URL} className="btn btn-primary btn-sm">Join again</a>}
          </>
        )}
        {error && (
          <div role="alert" className="text-sm text-red-600">
            {error}{' '}
            {!billing && <button type="button" onClick={load} className="underline font-semibold">Try again</button>}
          </div>
        )}
      </div>
    </section>
  )
}
