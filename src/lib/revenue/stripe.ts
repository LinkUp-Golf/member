// Reads membership subscriptions and their invoices from Stripe, as the plain
// facts src/lib/revenue/rules.ts works from. Server-only, and it only reads.
//
// STRIPE_REPORTING_KEY is a restricted key that can read and nothing else (Customers,
// Subscriptions, Invoices, Charges and Refunds). Without it, the key that
// issues the late-cancellation invoices is used.
//
// Every subscription in the account is a membership: External Outreach and
// late-cancellation fees are single invoices.

import Stripe from 'stripe'
import { HISTORY_MONTHS, type InvoiceFact, type SubscriptionFact } from './rules'

const key = () => process.env.STRIPE_REPORTING_KEY || process.env.STRIPE_SECRET_KEY || ''

export const revenueEnabled = () => key() !== ''
/** A test key reads Stripe's sandbox, which holds no real members. */
export const isLiveKey = () => /^(sk|rk)_live_/.test(key())

let client: Stripe | null = null
let clientKey = ''
function stripe(): Stripe {
  if (!client || clientKey !== key()) {
    clientKey = key()
    client = new Stripe(clientKey, { appInfo: { name: 'LinkUp Golf' }, maxNetworkRetries: 2, timeout: 20_000 })
  }
  return client
}

const iso = (seconds: number | null | undefined) => (seconds ? new Date(seconds * 1000).toISOString() : null)
const idOf = (v: string | { id: string } | null | undefined) => (typeof v === 'string' ? v : v?.id ?? null)

export function toSubscriptionFact(s: Stripe.Subscription): SubscriptionFact {
  const customer = typeof s.customer === 'object' && !s.customer.deleted ? s.customer : null
  const items = s.items.data
  const recurring = items[0]?.price.recurring
  const nextChargeAt = iso(items[0]?.current_period_end)
  return {
    id: s.id,
    customerId: idOf(s.customer) as string,
    name: customer?.name?.trim() || customer?.email || 'No name',
    email: customer?.email ?? null,
    contactId: s.metadata?.contactId || null,
    status: s.status,
    paused: !!s.pause_collection || s.status === 'paused',
    resumesAt: iso(s.pause_collection?.resumes_at),
    amount: items.reduce((sum, i) => sum + (i.price.unit_amount ?? 0) * (i.quantity ?? 1), 0),
    interval: (recurring?.interval ?? 'month') as SubscriptionFact['interval'],
    intervalCount: recurring?.interval_count ?? 1,
    anchor: iso(s.billing_cycle_anchor) as string,
    nextChargeAt,
    endsAt: iso(s.cancel_at) ?? (s.cancel_at_period_end ? nextChargeAt : null),
    canceledAt: iso(s.canceled_at),
    lostToFailedCard: s.cancellation_details?.reason === 'payment_failed',
    // Stripe keeps credit as a negative balance.
    credit: Math.max(0, -(customer?.balance ?? 0)),
    hasStripeDiscount: s.discounts.length > 0 || items.some(i => i.discounts.length > 0),
  }
}

/** Null for an invoice that belongs to no subscription. */
export function toInvoiceFact(i: Stripe.Invoice, refundedByPayment: ReadonlyMap<string, number>): InvoiceFact | null {
  const subscriptionId = idOf(i.parent?.subscription_details?.subscription)
  if (!subscriptionId || !i.id) return null
  const payments = (i.payments?.data ?? []).map(p => idOf(p.payment.payment_intent) ?? idOf(p.payment.charge))
  const refunded = [...new Set(payments)].reduce((sum, p) => sum + (p ? refundedByPayment.get(p) ?? 0 : 0), 0)
  // GHL adds a coupon as a line of its own: "ANNOCT - Linkup Golf Membership", -$100.
  const coupon = i.lines.data.find(l => l.amount < 0)?.description?.split(' - ')[0]?.trim() || null
  return {
    id: i.id,
    subscriptionId,
    status: i.status ?? 'draft',
    total: i.total,
    kept: Math.max(0, i.amount_paid - refunded),
    refunded,
    amountDue: i.amount_remaining,
    createdAt: iso(i.created) as string,
    paidAt: i.amount_paid > 0 ? iso(i.status_transitions.paid_at) : null,
    coupon,
  }
}

export async function readStripe(now: Date): Promise<{ subs: SubscriptionFact[]; invoices: InvoiceFact[] }> {
  // A month more than is shown: an invoice can be paid weeks after it's made.
  const since = Math.floor(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - HISTORY_MONTHS, 1) / 1000)
  const [subs, invoices, refunds] = await Promise.all([
    all(stripe().subscriptions.list({ status: 'all', limit: 100, expand: ['data.customer'] })),
    all(stripe().invoices.list({ created: { gte: since }, limit: 100, expand: ['data.payments'] })),
    all(stripe().refunds.list({ created: { gte: since }, limit: 100 })),
  ])

  const refunded = new Map<string, number>()
  for (const r of refunds) {
    if (r.status === 'failed' || r.status === 'canceled') continue
    const payment = idOf(r.payment_intent) ?? idOf(r.charge)
    if (payment) refunded.set(payment, (refunded.get(payment) ?? 0) + r.amount)
  }
  return {
    subs: subs.map(toSubscriptionFact),
    invoices: invoices.map(i => toInvoiceFact(i, refunded)).filter((i): i is InvoiceFact => !!i),
  }
}

async function all<T>(list: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = []
  for await (const item of list) out.push(item)
  return out
}
