import { describe, expect, it } from 'vitest'
import {
  addMonths, buildReport, chargeDays, collectedIn, dollars, expectedCharges, findLeakage, forecastByMonth,
  monthlyAmount, pastMonths, type Decision, type InvoiceFact, type MemberFact, type SubscriptionFact,
} from '@/lib/revenue/rules'

const NOW = new Date('2026-12-23T18:00:00Z')
const TAG = 'member-active-SD'

const sub = (id: string, over: Partial<SubscriptionFact> = {}): SubscriptionFact => ({
  id, customerId: `cus_${id}`, name: id, email: `${id}@example.com`, contactId: `ghl_${id}`,
  status: 'active', paused: false, resumesAt: null, amount: 10000, interval: 'month', intervalCount: 1,
  anchor: '2026-10-10T20:00:00Z', nextChargeAt: '2027-01-10T20:00:00Z', endsAt: null, canceledAt: null,
  lostToFailedCard: false, credit: 0, hasStripeDiscount: false, ...over,
})
const inv = (subscriptionId: string, day: string, over: Partial<InvoiceFact> = {}): InvoiceFact => ({
  id: `in_${subscriptionId}_${day}`, subscriptionId, status: 'paid', total: 10000, kept: 10000, refunded: 0, amountDue: 10000,
  createdAt: `${day}T20:00:00Z`, paidAt: `${day}T20:00:00Z`, coupon: null, ...over,
})
const member = (id: string, tags: string[], over: Partial<MemberFact> = {}): MemberFact => ({
  id: `m_${id}`, name: id, email: `${id}@example.com`, contactId: `ghl_${id}`, tags, isAdmin: false, ...over,
})
const leak = (subs: SubscriptionFact[], invoices: InvoiceFact[] = [], members: MemberFact[] = [], decisions: [string, Decision][] = []) =>
  findLeakage(subs, invoices, members, new Map(decisions), NOW)
const totals = (subs: SubscriptionFact[], invoices: InvoiceFact[] = []) => forecastByMonth(subs, invoices, NOW).map(m => m.total)

describe('the forecast', () => {
  it('adds what is collected this month to what is still to come', () => {
    const subs = [sub('ann'), sub('bob', { anchor: '2026-10-28T20:00:00Z', nextChargeAt: '2026-12-28T20:00:00Z' })]
    const [dec, jan] = forecastByMonth(subs, [inv('ann', '2026-12-10')], NOW)
    expect(dec).toEqual({ month: '2026-12', collected: 10000, toCome: 10000, total: 20000, charges: 1 })
    expect(jan).toMatchObject({ month: '2027-01', total: 20000, charges: 2 })
  })

  it('leaves out a paused subscription, or counts it from its resume date', () => {
    expect(totals([sub('ann', { paused: true })])).toEqual([0, 0, 0, 0, 0, 0])
    expect(totals([sub('ann', { paused: true, resumesAt: '2027-03-01T08:00:00Z' })])).toEqual([0, 0, 0, 10000, 10000, 10000])
  })

  it('leaves out a failing card and a canceled subscription', () => {
    expect(totals([sub('ann', { status: 'past_due' }), sub('bob', { status: 'canceled' })])).toEqual([0, 0, 0, 0, 0, 0])
  })

  it('stops at the end date', () => {
    expect(totals([sub('ann', { endsAt: '2027-02-10T20:00:00Z' })])).toEqual([0, 10000, 0, 0, 0, 0])
  })

  it('uses up a credit before counting money', () => {
    expect(totals([sub('ann', { credit: 15000 })])).toEqual([0, 0, 5000, 10000, 10000, 10000])
  })

  it('counts a yearly membership once, in its month', () => {
    expect(totals([sub('ann', { interval: 'year', amount: 120000, nextChargeAt: '2027-02-10T20:00:00Z' })])).toEqual([0, 0, 120000, 0, 0, 0])
    expect(monthlyAmount(sub('ann', { interval: 'year', amount: 120000 }))).toBe(10000)
  })

  it('charges the 31st on the last day of a shorter month, then goes back', () => {
    const s = sub('ann', { anchor: '2026-10-31T20:00:00Z', nextChargeAt: '2026-12-31T20:00:00Z' })
    expect(expectedCharges([s], NOW).map(c => c.date)).toEqual(['2026-12-31', '2027-01-31', '2027-02-28', '2027-03-31', '2027-04-30', '2027-05-31'])
  })

  it('reads days in Pacific time, across the year end', () => {
    const s = sub('ann', { anchor: '2026-12-01T03:00:00Z', nextChargeAt: '2027-01-01T03:00:00Z' })
    expect(expectedCharges([s], NOW)[0]?.date).toBe('2026-12-31')
    expect(chargeDays([s])[29]?.names).toEqual(['ann'])
    expect(addMonths('2026-11', 3)).toBe('2027-02')
  })
})

describe('what came in', () => {
  it('counts money kept in the month it was paid', () => {
    const invoices = [
      inv('ann', '2026-11-10'),
      inv('bob', '2026-11-26', { paidAt: '2026-12-07T20:00:00Z' }),
      inv('cal', '2026-11-12', { kept: 0, refunded: 10000 }),
      inv('dee', '2026-11-13', { total: 0, kept: 0 }),
    ]
    expect(collectedIn(invoices, '2026-11')).toEqual({ amount: 10000, payments: 1 })
    expect(collectedIn(invoices, '2026-12')).toEqual({ amount: 10000, payments: 1 })
  })

  it('sets past months beside the forecast kept for each', () => {
    const past = pastMonths([inv('ann', '2026-11-10')], new Map([['2026-11', 12000]]), NOW)
    expect(past.map(p => p.month)).toEqual(['2026-07', '2026-08', '2026-09', '2026-10', '2026-11'])
    expect(past[4]).toEqual({ month: '2026-11', amount: 10000, payments: 1, forecast: 12000 })
    expect(past[3]?.forecast).toBeNull()
  })
})

describe('charge days', () => {
  it('lists paying members only', () => {
    const days = chargeDays([sub('bob'), sub('ann'), sub('cal', { paused: true }), sub('dee', { status: 'past_due' })])
    expect(days).toHaveLength(31)
    expect(days[9]).toEqual({ day: 10, amount: 20000, names: ['ann', 'bob'] })
  })
})

describe('leakage', () => {
  it('puts a failing card first, with how long ago it failed', () => {
    const l = leak([sub('ann', { status: 'past_due' })], [inv('ann', '2026-12-20', { status: 'open', kept: 0, paidAt: null })])
    expect(l.failing[0]).toMatchObject({ name: 'ann', monthly: 10000 })
    expect(l.failing[0]?.detail).toContain('Dec 20, 2026 charge, 3 days ago')
  })

  it('lists members lost to a failed card, unless they came back', () => {
    const lost = { status: 'canceled', lostToFailedCard: true, canceledAt: '2026-11-29T20:00:00Z' }
    const l = leak(
      [sub('ann', lost), sub('bob', lost), sub('bob2', { email: 'BOB@example.com' }), sub('cal', { ...lost, lostToFailedCard: false })],
      [inv('ann', '2026-11-15', { status: 'open', kept: 0, paidAt: null })],
    )
    expect(l.lostToCard.map(r => r.name)).toEqual(['ann'])
    expect(l.lostToCard[0]?.detail).toBe('Card failed, so Stripe canceled it on Nov 29, 2026. $100 still unpaid.')
  })

  it('says when a paused member last paid, and whether they still have access', () => {
    const l = leak(
      [sub('ann', { paused: true }), sub('bob', { paused: true, resumesAt: '2027-12-31T20:00:00Z' })],
      [inv('ann', '2026-11-10'), inv('ann', '2026-12-10', { kept: 0, refunded: 10000 })],
      [member('bob', [TAG])],
    )
    expect(l.paused.map(r => [r.name, r.hasAccess, r.detail])).toEqual([
      ['bob', true, 'Resumes Dec 31, 2027. No payment kept in the last 6 months.'],
      ['ann', false, 'No resume date. Last paid Nov 10, 2026.'],
    ])
  })

  it('finds members with no subscription, by contact and then by email', () => {
    const l = leak(
      [sub('ann', { email: 'other@example.com' }), sub('bob', { contactId: null })],
      [],
      [member('ann', [TAG]), member('bob', [TAG]), member('cal', [TAG]), member('dee', ['temporary-member']), member('eve', ['member-guest']), member('gil', [TAG], { isAdmin: true })],
    )
    expect(l.noSubscription.map(r => r.name)).toEqual(['cal', 'dee'])
    expect(l.noSubscription[0]?.monthly).toBe(10000)
  })

  it('counts free hosts without calling them a leak, and flags a host who is charged', () => {
    const l = leak([sub('ann')], [], [member('ann', [TAG, 'host-san diego']), member('bob', ['host-san diego'])])
    expect(l.noSubscription).toEqual([])
    expect(l.freeHosts).toBe(1)
    expect(l.hostsCharged.map(r => r.name)).toEqual(['ann'])
  })

  it('moves a member marked free or paying another way out of the total', () => {
    const people = [member('ann', [TAG]), member('bob', [TAG]), member('cal', [TAG])]
    const l = leak([sub('zed')], [], people, [['m_ann', 'free'], ['m_bob', 'pays_elsewhere'], ['m_cal', 'follow_up']])
    expect(l.noSubscription.map(r => [r.name, r.decision])).toEqual([['cal', 'follow_up']])
    expect(l.settled.map(r => [r.name, r.monthly])).toEqual([['ann', 0], ['bob', 0]])
  })

  it('puts a coupon that ran twice above first months free', () => {
    const zero = (id: string, day: string) => inv(id, day, { total: 0, kept: 0, coupon: `${id.toUpperCase()}OCT` })
    const l = leak([sub('ann'), sub('bob', { credit: 10000 })], [zero('ann', '2026-12-10'), zero('bob', '2026-10-29'), zero('bob', '2026-11-29')])
    expect(l.freeMonths.map(r => r.detail)).toEqual([
      'Billed $0 2 times: Oct 29, 2026 and Nov 29, 2026 (coupon BOBOCT). $100 credit still to use.',
      'Billed $0: Dec 10, 2026 (coupon ANNOCT).',
    ])
  })
})

describe('the report', () => {
  it('has the headline numbers', () => {
    const r = buildReport({ subs: [sub('ann'), sub('bob', { paused: true })], invoices: [], members: [], decisions: new Map(), forecasts: new Map(), live: true, now: NOW })
    expect(r).toMatchObject({ paying: 1, perMonth: 10000, live: true })
    expect(dollars(440000)).toBe('$4,400')
    expect(dollars(1050)).toBe('$10.50')
  })
})
