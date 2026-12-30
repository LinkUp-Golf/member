// The card a membership is charged to: whose subscription it is, what is
// charged when a new card is added, and that nothing is ever charged twice.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SubscriptionFact } from '@/lib/revenue/rules'
import { cardExpired, cardLabel, checkoutMessage, describeBilling, pickSubscription } from '@/lib/billing/rules'
import { cardLinkToken, readCardLink } from '@/lib/billing/link'

const h = vi.hoisted(() => ({ stripe: null as unknown, member: null as unknown, email: vi.fn(), push: vi.fn(), restore: vi.fn(async (_f: unknown) => true) }))
vi.mock('@/lib/stripe/client', () => ({ getStripe: () => h.stripe }))
vi.mock('@/lib/email/send', () => ({ sendNotificationEmail: h.email }))
vi.mock('@/lib/push', async orig => ({ ...(await orig<object>()), sendPushToMember: h.push }))
vi.mock('@/lib/supabase-server', () => ({
  createAdminClient: () => {
    const q = { select: () => q, eq: () => q, limit: () => q, maybeSingle: async () => ({ data: h.member, error: null }), single: async () => ({ data: h.member, error: null }) }
    return { from: () => q }
  },
}))
vi.mock('@/lib/billing/restore', async orig => ({ ...(await orig<object>()), restoreMembership: h.restore }))
import { finishCardUpdate, restoreAfterPayment, startForMember, tellCardFailed } from '@/lib/billing/card'

const fact = (id: string, over: Partial<SubscriptionFact> = {}): SubscriptionFact => ({
  id, customerId: 'cus_1', name: 'Ann', email: 'ann@example.com', contactId: 'ghl1', status: 'active', paused: false,
  resumesAt: null, amount: 10000, interval: 'month', intervalCount: 1, anchor: '2026-10-10T20:00:00Z',
  nextChargeAt: '2027-01-10T20:00:00Z', endsAt: null, canceledAt: null, lostToFailedCard: false, credit: 0, hasStripeDiscount: false, ...over,
})
const missed = [{ id: 'in_1', amountDue: 10000 }]

describe('which subscription', () => {
  it('takes a failing one before a charging one before a paused one', () => {
    const [ok, bad, paused] = [fact('ok'), fact('bad', { status: 'past_due' }), fact('paused', { paused: true })]
    expect(pickSubscription([paused, ok, bad])?.id).toBe('bad')
    expect(pickSubscription([paused, ok])?.id).toBe('ok')
    expect(pickSubscription([paused])?.id).toBe('paused')
  })
  it('mentions an ended one only when a failed card ended it', () => {
    expect(pickSubscription([fact('left', { status: 'canceled' })])).toBeNull()
    expect(describeBilling(pickSubscription([fact('lost', { status: 'canceled', lostToFailedCard: true })]), [], null).state).toBe('ended')
  })
  it('owes a missed payment only while failing, never while paused', () => {
    expect(describeBilling(fact('a', { status: 'past_due' }), missed, null)).toMatchObject({ state: 'failing', missed: 10000 })
    expect(describeBilling(fact('a', { status: 'past_due', paused: true }), missed, null)).toMatchObject({ state: 'paused', missed: 0 })
    expect(describeBilling(fact('a'), missed, null)).toMatchObject({ state: 'active', missed: 0 })
  })
  it('says on Stripe’s page what will be charged', () => {
    expect(checkoutMessage('failing', 10000)).toContain('$100')
    expect(checkoutMessage('active', 0)).toContain('Nothing is charged now')
  })
  it('names a card and knows when it has expired', () => {
    const card = { brand: 'visa', last4: '4242', expMonth: 12, expYear: 2026 }
    expect(cardLabel(card)).toBe('Visa ending 4242')
    expect(cardExpired(card, new Date(2026, 11, 31))).toBe(false)
    expect(cardExpired(card, new Date(2027, 0, 1))).toBe(true)
  })
})

describe('the emailed link', () => {
  beforeEach(() => vi.stubEnv('EMAIL_UNSUBSCRIBE_SECRET', 'secret'))
  const now = new Date('2026-12-23T12:00:00Z')
  it('names its subscription for 30 days', () => {
    const t = cardLinkToken('sub_1', now)
    expect(readCardLink(t, new Date('2027-01-21T12:00:00Z'))).toBe('sub_1')
    expect(readCardLink(t, new Date('2027-01-23T12:00:00Z'))).toBeNull()
  })
  it('refuses one that was altered', () => {
    const t = cardLinkToken('sub_1', now)
    for (const bad of [t.replace('sub_1', 'sub_2'), `${t}x`, `${t}.x`, '', null, 5]) expect(readCardLink(bad, now)).toBeNull()
  })
})

// ---- Against a stand-in for Stripe -----------------------------

const stripeSub = (over: object = {}) => ({
  id: 'sub_1', status: 'past_due', customer: { id: 'cus_1', name: 'Ann', email: 'ann@example.com', balance: 0 }, metadata: { contactId: 'ghl1' },
  pause_collection: null, billing_cycle_anchor: 1_790_000_000, cancel_at: null, cancel_at_period_end: false, canceled_at: null,
  cancellation_details: { reason: null }, discounts: [],
  items: { data: [{ quantity: 1, current_period_end: 1_800_000_000, discounts: [], price: { unit_amount: 10000, recurring: { interval: 'month', interval_count: 1 } } }] },
  ...over,
})
function fakeStripe({ sub = {}, decline = false }: { sub?: object; decline?: boolean } = {}) {
  const session = { id: 'cs_1', mode: 'setup', status: 'complete', setup_intent: { payment_method: 'pm_new' }, metadata: { linkup_card_subscription: 'sub_1', linkup_card_invoices: 'in_1' } as Record<string, string> }
  const invoice = {
    id: 'in_1', status: 'open', amount_remaining: 10000, attempt_count: 1, billing_reason: 'subscription_cycle', hosted_invoice_url: 'https://pay.example/in_1',
    metadata: {} as Record<string, string>, parent: { subscription_details: { subscription: 'sub_1' } },
  }
  const s = stripeSub(sub)
  return {
    session, invoice,
    checkout: { sessions: {
      create: vi.fn(async (_p: Record<string, unknown>) => ({ url: 'https://checkout.example' })),
      retrieve: vi.fn(async () => session),
      update: vi.fn(async (_id: string, p: { metadata: Record<string, string> }) => Object.assign(session.metadata, p.metadata)),
    } },
    subscriptions: { retrieve: vi.fn(async () => s), update: vi.fn(async () => s), search: vi.fn(async () => ({ data: [s] })), list: vi.fn(async () => ({ data: [s] })) },
    customers: { update: vi.fn(), list: vi.fn(async () => ({ data: [{ id: 'cus_1' }] })) },
    invoices: {
      list: vi.fn(async () => ({ data: [invoice] })),
      retrieve: vi.fn(async () => ({ ...invoice })),
      update: vi.fn(async (_id: string, p: { metadata: Record<string, string> }) => Object.assign(invoice.metadata, p.metadata)),
      pay: vi.fn(async () => { if (decline) throw Object.assign(new Error('declined'), { type: 'StripeCardError' }); invoice.status = 'paid' }),
    },
  }
}
const use = (o?: Parameters<typeof fakeStripe>[0]) => { const s = fakeStripe(o); h.stripe = s; return s }

describe('adding a new card', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('EMAIL_UNSUBSCRIBE_SECRET', 'secret')
    h.member = { id: 'm1', email: 'ann@app.example', ghl_contact_id: 'ghl1' }
  })

  it('opens Stripe’s page naming only the missed invoices', async () => {
    const s = use()
    expect(await startForMember('m1')).toBe('https://checkout.example')
    expect(s.checkout.sessions.create.mock.calls[0]?.[0]).toMatchObject({ mode: 'setup', customer: 'cus_1', metadata: { linkup_card_subscription: 'sub_1', linkup_card_invoices: 'in_1' } })
  })

  it('puts the card on the subscription, then pays what was missed', async () => {
    const s = use()
    expect(await finishCardUpdate('cs_1')).toEqual({ result: 'paid', payUrl: null })
    expect(s.subscriptions.update).toHaveBeenCalledWith('sub_1', { default_payment_method: 'pm_new' })
    expect(s.invoices.pay).toHaveBeenCalledTimes(1)
  })

  it('does nothing the second time', async () => {
    const s = use()
    await finishCardUpdate('cs_1')
    expect(await finishCardUpdate('cs_1')).toEqual({ result: 'paid', payUrl: null })
    expect(s.subscriptions.update).toHaveBeenCalledTimes(1)
    expect(s.invoices.pay).toHaveBeenCalledTimes(1)
  })

  it('charges a paused member nothing', async () => {
    const s = use({ sub: { status: 'active', pause_collection: { behavior: 'void', resumes_at: null } } })
    expect(await finishCardUpdate('cs_1')).toEqual({ result: 'saved', payUrl: null })
    expect(s.invoices.pay).not.toHaveBeenCalled()
  })

  it('offers the invoice to pay when the new card is declined', async () => {
    use({ decline: true })
    const declined = { result: 'declined', payUrl: 'https://pay.example/in_1' }
    expect(await finishCardUpdate('cs_1')).toEqual(declined)
    expect(await finishCardUpdate('cs_1')).toEqual(declined)
  })

  it('leaves an ended subscription and an unfinished session alone', async () => {
    const s = use({ sub: { status: 'canceled' } })
    expect((await finishCardUpdate('cs_1'))?.result).toBe('ended')
    const open = use()
    open.session.status = 'open'
    expect(await finishCardUpdate('cs_1')).toBeNull()
    expect([...s.subscriptions.update.mock.calls, ...open.subscriptions.update.mock.calls]).toEqual([])
  })
})

describe('a failed payment', () => {
  beforeEach(() => { vi.clearAllMocks(); vi.stubEnv('EMAIL_UNSUBSCRIBE_SECRET', 'secret'); h.member = { id: 'm1', email: 'ann@app.example' } })

  it('tells the member once, however often Stripe retries', async () => {
    use()
    await tellCardFailed('in_1')
    await tellCardFailed('in_1')
    expect(h.email).toHaveBeenCalledTimes(1)
    expect(h.email.mock.calls[0]?.[0]).toEqual(['ann@app.example'])
    expect(h.email.mock.calls[0]?.[1].url).toMatch(/^\/update-card\?t=sub_1/)
    expect(h.push).toHaveBeenCalledTimes(1)
  })

  it('says nothing about a sign-up at checkout or a paused subscription', async () => {
    use().invoice.billing_reason = 'subscription_create'
    await tellCardFailed('in_1')
    use({ sub: { pause_collection: { behavior: 'void', resumes_at: null } } })
    await tellCardFailed('in_1')
    expect(h.email).not.toHaveBeenCalled()
  })
})

describe('access after paying up', () => {
  beforeEach(() => { vi.clearAllMocks(); h.member = { id: 'm1', email: 'ann@app.example' } })

  it('comes back once the missed payment clears', async () => {
    const s = use({ sub: { status: 'active' } })
    // Failing until the invoice is paid.
    s.subscriptions.retrieve.mockResolvedValueOnce(stripeSub() as never)
    expect((await finishCardUpdate('cs_1'))?.result).toBe('paid')
    expect(h.restore).toHaveBeenCalledTimes(1)
  })
  it('a problem restoring it never hides that they paid, and the webhook tries again', async () => {
    const s = use({ sub: { status: 'active' } })
    s.subscriptions.retrieve.mockResolvedValueOnce(stripeSub() as never)
    h.restore.mockRejectedValueOnce(new Error('GHL down'))
    expect((await finishCardUpdate('cs_1'))?.result).toBe('paid')
    await restoreAfterPayment('in_1')
    expect(h.restore).toHaveBeenCalledTimes(2)
  })
  it('stays closed while the new card is declined or another payment is still owed', async () => {
    use({ decline: true })
    await finishCardUpdate('cs_1')
    use().invoice.attempt_count = 2
    await restoreAfterPayment('in_1')
    expect(h.restore).not.toHaveBeenCalled()
  })
  it('is not touched by an ordinary renewal', async () => {
    use({ sub: { status: 'active' } })
    await restoreAfterPayment('in_1')
    expect(h.restore).not.toHaveBeenCalled()
  })
  it('comes back when a retry, or Stripe’s own page, takes the payment', async () => {
    use({ sub: { status: 'active' } }).invoice.attempt_count = 3
    await restoreAfterPayment('in_1')
    use({ sub: { status: 'active' } }).invoice.metadata.linkup_card_email_sent = 'yes'
    await restoreAfterPayment('in_1')
    expect(h.restore).toHaveBeenCalledTimes(2)
  })
})
