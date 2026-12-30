// A member's monthly membership card: which subscription is theirs, what they
// are told about it, and when a new card can be added (Greg, 2026-12-23).
// Pure: src/lib/billing/card.ts reads and writes Stripe.
//
// GHL sells the membership and Stripe charges it, so the card lives in Stripe.

import { dollars, isFailing, isRunning, type SubscriptionFact } from '@/lib/revenue/rules'

/** On the Stripe Checkout session that collects a new card. */
export const CARD_SUBSCRIPTION_KEY = 'linkup_card_subscription'
/** The missed invoices the member was shown, comma separated: only these are charged. */
export const CARD_INVOICES_KEY = 'linkup_card_invoices'
/** Written on the session once it's been applied, so it is never applied twice. */
export const CARD_RESULT_KEY = 'linkup_card_result'
/** Written on an invoice once its member has been emailed that it failed. */
export const CARD_EMAILED_KEY = 'linkup_card_email_sent'

export interface CardFact { brand: string; last4: string; expMonth: number; expYear: number }
export interface MissedInvoice { id: string; amountDue: number }

export type BillingState = 'none' | 'active' | 'failing' | 'paused' | 'ended'

export interface MembershipBilling {
  state: BillingState
  /** One charge, in cents. */
  amount: number
  /** 'month', 'year', '3 months'. */
  every: string
  nextChargeAt: string | null
  endsAt: string | null
  /** What failed and is still owed, in cents. */
  missed: number
  card: CardFact | null
}

export const NO_BILLING: MembershipBilling = {
  state: 'none', amount: 0, every: 'month', nextChargeAt: null, endsAt: null, missed: 0, card: null,
}

/**
 * The subscription a member's card belongs to: a failing one first, then one
 * that's charging, then a paused one. With none of those, the last one Stripe
 * ended because the card kept failing. Any other ended subscription was ended
 * on purpose and isn't brought up.
 */
export function pickSubscription(subs: readonly SubscriptionFact[]): SubscriptionFact | null {
  const rank = (s: SubscriptionFact) =>
    isFailing(s) && !s.paused ? 0 : isRunning(s) && !s.paused ? 1 : isRunning(s) || isFailing(s) ? 2 : s.lostToFailedCard ? 3 : 9
  return [...subs]
    .filter(s => rank(s) < 9)
    .sort((a, b) => rank(a) - rank(b) || (b.canceledAt ?? b.anchor).localeCompare(a.canceledAt ?? a.anchor))[0] ?? null
}

export function billingState(s: SubscriptionFact | null): BillingState {
  if (!s) return 'none'
  if (!isRunning(s) && !isFailing(s)) return s.lostToFailedCard ? 'ended' : 'none'
  if (s.paused) return 'paused'
  return isFailing(s) ? 'failing' : 'active'
}

/** A new card can be added while the subscription is alive, paused included. */
export const canUpdateCard = (state: BillingState) => state === 'active' || state === 'failing' || state === 'paused'

/** Only a failing subscription's missed payment is taken; never a paused member's. */
export const missedToCharge = (state: BillingState, open: readonly MissedInvoice[]): MissedInvoice[] =>
  state === 'failing' ? open.filter(i => i.amountDue > 0) : []

export const total = (invoices: readonly MissedInvoice[]) => invoices.reduce((sum, i) => sum + i.amountDue, 0)

export function describeBilling(s: SubscriptionFact | null, open: readonly MissedInvoice[], card: CardFact | null): MembershipBilling {
  const state = billingState(s)
  if (!s || state === 'none') return NO_BILLING
  return {
    state,
    amount: s.amount,
    every: s.intervalCount === 1 ? s.interval : `${s.intervalCount} ${s.interval}s`,
    nextChargeAt: state === 'active' ? s.nextChargeAt : null,
    endsAt: state === 'active' ? s.endsAt : null,
    missed: total(missedToCharge(state, open)),
    card,
  }
}

/** Written on a missed invoice before a new card is tried on it. */
export const CARD_TRIED_KEY = 'linkup_card_tried'

/**
 * Whether a paid invoice had failed first. Only then can paying it bring a
 * membership back: an ordinary renewal must not undo an admin who took the tag off.
 */
export const wasMissed = (i: { attemptCount: number; metadata: Record<string, string> | null }) =>
  i.attemptCount > 1 || !!i.metadata?.[CARD_EMAILED_KEY] || !!i.metadata?.[CARD_TRIED_KEY]

/** Shown on Stripe's page above its button, so nobody is charged by surprise. */
export function checkoutMessage(state: BillingState, missed: number): string {
  if (state === 'failing' && missed > 0) {
    return `When you save this card, LinkUp Golf will charge it ${dollars(missed)} for your missed membership payment, and use it for your membership from now on.`
  }
  if (state === 'paused') return 'Your membership payments are paused. Nothing is charged now; this card is used if they start again.'
  return 'Nothing is charged now. LinkUp Golf will use this card from your next membership payment.'
}

export const CARD_RESULTS = ['saved', 'paid', 'declined', 'ended'] as const
export type CardResult = (typeof CARD_RESULTS)[number]
export const isCardResult = (v: unknown): v is CardResult => CARD_RESULTS.includes(v as CardResult)

/** 'Visa ending 4242'. */
export function cardLabel(card: CardFact): string {
  const brand = card.brand === 'amex' ? 'American Express' : card.brand.charAt(0).toUpperCase() + card.brand.slice(1)
  return `${brand} ending ${card.last4}`
}

export function cardExpired(card: CardFact, now: Date): boolean {
  return card.expYear * 12 + card.expMonth < now.getFullYear() * 12 + now.getMonth() + 1
}
