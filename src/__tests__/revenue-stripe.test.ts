// How Stripe's records become the facts the revenue rules work from.
import type Stripe from 'stripe'
import { describe, expect, it } from 'vitest'
import { toInvoiceFact, toSubscriptionFact } from '@/lib/revenue/stripe'

const at = (day: string) => Date.parse(`${day}T20:00:00Z`) / 1000

const subscription = (over: object = {}) => ({
  id: 'sub_1', status: 'active', customer: { id: 'cus_1', name: 'Ann Example', email: 'ann@example.com', balance: 0 },
  metadata: { contactId: 'ghl_1' }, pause_collection: null, billing_cycle_anchor: at('2026-10-10'),
  cancel_at: null, cancel_at_period_end: false, canceled_at: null, cancellation_details: { reason: null }, discounts: [],
  items: { data: [{ quantity: 1, current_period_end: at('2027-01-10'), discounts: [], price: { unit_amount: 10000, recurring: { interval: 'month', interval_count: 1 } } }] },
  ...over,
}) as unknown as Stripe.Subscription

const invoice = (over: object = {}) => ({
  id: 'in_1', status: 'paid', total: 10000, amount_paid: 10000, amount_remaining: 0, created: at('2026-12-10'),
  status_transitions: { paid_at: at('2026-12-11') }, lines: { data: [{ amount: 10000, description: 'Linkup Golf Membership' }] },
  parent: { subscription_details: { subscription: 'sub_1' } }, payments: { data: [{ payment: { payment_intent: 'pi_1' } }] },
  ...over,
}) as unknown as Stripe.Invoice

describe('a subscription', () => {
  it('reads the amount, the next charge and the GHL contact', () => {
    expect(toSubscriptionFact(subscription())).toMatchObject({
      name: 'Ann Example', contactId: 'ghl_1', amount: 10000, paused: false, credit: 0,
      nextChargeAt: '2027-01-10T20:00:00.000Z', endsAt: null, lostToFailedCard: false,
    })
  })

  it('sees a pause that Stripe still calls active', () => {
    expect(toSubscriptionFact(subscription({ pause_collection: { behavior: 'void', resumes_at: null } }))).toMatchObject({ status: 'active', paused: true, resumesAt: null })
  })

  it('reads a negative balance as credit, and what the customer owes as none', () => {
    expect(toSubscriptionFact(subscription({ customer: { id: 'c', balance: -10000 } })).credit).toBe(10000)
    expect(toSubscriptionFact(subscription({ customer: { id: 'c', balance: 500 } })).credit).toBe(0)
  })

  it('ends at the period end when set to cancel then', () => {
    expect(toSubscriptionFact(subscription({ cancel_at_period_end: true })).endsAt).toBe('2027-01-10T20:00:00.000Z')
  })

  it('knows a card failure from a choice to leave', () => {
    expect(toSubscriptionFact(subscription({ status: 'canceled', cancellation_details: { reason: 'payment_failed' } })).lostToFailedCard).toBe(true)
    expect(toSubscriptionFact(subscription({ status: 'canceled', cancellation_details: { reason: 'cancellation_requested' } })).lostToFailedCard).toBe(false)
  })

  it('copes with a deleted customer', () => {
    expect(toSubscriptionFact(subscription({ customer: { id: 'cus_1', deleted: true } }))).toMatchObject({ customerId: 'cus_1', name: 'No name', email: null })
  })
})

describe('an invoice', () => {
  it('takes refunds off what was kept', () => {
    expect(toInvoiceFact(invoice(), new Map([['pi_1', 10000]]))).toMatchObject({ kept: 0, refunded: 10000 })
    expect(toInvoiceFact(invoice(), new Map())).toMatchObject({ kept: 10000, paidAt: '2026-12-11T20:00:00.000Z' })
  })

  it("names the coupon GHL added as a line", () => {
    const lines = { data: [{ amount: 10000, description: 'Linkup Golf Membership' }, { amount: -10000, description: 'ANNOCT - Linkup Golf Membership' }] }
    expect(toInvoiceFact(invoice({ total: 0, amount_paid: 0, lines, payments: { data: [] } }), new Map())).toMatchObject({ coupon: 'ANNOCT', kept: 0, paidAt: null })
  })

  it('ignores an invoice with no subscription, such as a cancellation fee', () => {
    expect(toInvoiceFact(invoice({ parent: null }), new Map())).toBeNull()
  })
})
