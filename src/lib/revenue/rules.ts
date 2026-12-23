// Membership revenue: what is coming in, on which days, and who isn't paying
// (Greg, 2026-12-23). Pure: src/lib/revenue/stripe.ts reads the facts,
// GET /api/insights/revenue puts them together, /insights/revenue shows them.
//
// GHL sells the membership and Stripe charges it, so Stripe is the only source
// of money here; counting GHL's subscriptions as well would double it. A
// paused subscription still says "active" in Stripe, so `paused` is its own
// fact. GHL adds a coupon to an invoice only when the invoice is made, so no
// forecast can see one coming: that's what `freeMonths` watches for afterwards.

import { hasHostMembership, hasHostTag, hasMembershipTag } from '@/lib/ghl/tags'

/** Months and charge days are read in the business's own timezone. */
export const REVENUE_TIMEZONE = 'America/Los_Angeles'
/** Months ahead on the forecast, this one included. */
export const FORECAST_MONTHS = 6
/** Months of payments read back, this one included. */
export const HISTORY_MONTHS = 6

export interface SubscriptionFact {
  id: string
  customerId: string
  name: string
  email: string | null
  /** The GHL contact GHL wrote on the subscription. */
  contactId: string | null
  /** Stripe's word: active, trialing, past_due, unpaid, canceled, … */
  status: string
  /** Collection is paused; the status stays "active". */
  paused: boolean
  resumesAt: string | null
  /** What one charge comes to, in cents. */
  amount: number
  interval: 'day' | 'week' | 'month' | 'year'
  intervalCount: number
  /** Stripe repeats charges on this moment's day of the month. */
  anchor: string
  nextChargeAt: string | null
  /** No charge from this moment on. */
  endsAt: string | null
  canceledAt: string | null
  /** Stripe ended it because the card kept failing. */
  lostToFailedCard: boolean
  /** Credit on the customer's account, in cents; it pays charges first. */
  credit: number
  /** A discount held in Stripe itself, which the forecast doesn't apply. */
  hasStripeDiscount: boolean
}

export interface InvoiceFact {
  id: string
  subscriptionId: string
  status: string
  total: number
  /** Kept: what was paid less what was refunded. */
  kept: number
  refunded: number
  amountDue: number
  createdAt: string
  paidAt: string | null
  coupon: string | null
}

export interface MemberFact {
  id: string
  name: string
  email: string | null
  contactId: string | null
  tags: string[]
  isAdmin: boolean
}

export const DECISIONS = ['free', 'pays_elsewhere', 'follow_up'] as const
export type Decision = (typeof DECISIONS)[number]
export const DECISION_LABEL: Record<Decision, string> = {
  free: 'Free',
  pays_elsewhere: 'Pays another way',
  follow_up: 'Follow up',
}
export const isDecision = (v: unknown): v is Decision => DECISIONS.includes(v as Decision)

// ---- Dates ----------------------------------------------------

const parts = new Intl.DateTimeFormat('en-CA', { timeZone: REVENUE_TIMEZONE, year: 'numeric', month: '2-digit', day: '2-digit' })
/** YYYY-MM-DD where the business is. */
export const localDate = (at: string | Date): string => parts.format(typeof at === 'string' ? new Date(at) : at)
export const localMonth = (at: string | Date): string => localDate(at).slice(0, 7)

/** `month` is YYYY-MM. */
export function addMonths(month: string, n: number): string {
  const [y = 0, m = 1] = month.split('-').map(Number)
  return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 7)
}

const DAY_MS = 86_400_000

/** The nth charge from the next one: the anchor's day, or the month's last day when it's shorter. */
function chargeAt(sub: SubscriptionFact, n: number): Date {
  const next = new Date(sub.nextChargeAt as string)
  if (sub.interval === 'day' || sub.interval === 'week') {
    return new Date(next.getTime() + n * sub.intervalCount * (sub.interval === 'week' ? 7 : 1) * DAY_MS)
  }
  if (n === 0) return next
  const months = n * sub.intervalCount * (sub.interval === 'year' ? 12 : 1)
  const y = next.getUTCFullYear()
  const m = next.getUTCMonth() + months
  const day = Math.min(new Date(sub.anchor).getUTCDate(), new Date(Date.UTC(y, m + 1, 0)).getUTCDate())
  return new Date(Date.UTC(y, m, day, next.getUTCHours(), next.getUTCMinutes(), next.getUTCSeconds()))
}

// ---- Which subscriptions are which -----------------------------

export const isRunning = (s: SubscriptionFact) => s.status === 'active' || s.status === 'trialing'
/** A card has failed and Stripe hasn't given up yet. */
export const isFailing = (s: SubscriptionFact) => s.status === 'past_due' || s.status === 'unpaid'
export const isPaying = (s: SubscriptionFact) => isRunning(s) && !s.paused
const isLive = (s: SubscriptionFact) => isRunning(s) || isFailing(s)

/** What a subscription comes to in an average month, in cents. */
export function monthlyAmount(s: SubscriptionFact): number {
  const perYear = { day: 365, week: 52, month: 12, year: 1 }[s.interval] / s.intervalCount
  return Math.round((s.amount * perYear) / 12)
}

// ---- Forecast -------------------------------------------------

export interface ExpectedCharge { subscriptionId: string; name: string; date: string; amount: number }

/**
 * Every charge expected from now to the end of the forecast. A paused
 * subscription counts from its resume date, and not at all without one; one
 * whose card is failing isn't counted until it's paid.
 */
export function expectedCharges(subs: readonly SubscriptionFact[], now: Date, months = FORECAST_MONTHS): ExpectedCharge[] {
  const lastMonth = addMonths(localMonth(now), months - 1)
  const credit = new Map<string, number>()
  const all: (ExpectedCharge & { customerId: string; at: number })[] = []
  for (const s of subs) {
    credit.set(s.customerId, s.credit)
    if (!isRunning(s) || !s.nextChargeAt || (s.paused && !s.resumesAt)) continue
    for (let n = 0; n < 1000; n++) {
      const at = chargeAt(s, n)
      if (localMonth(at) > lastMonth) break
      if (s.endsAt && at >= new Date(s.endsAt)) break
      if (at < now) continue
      if (s.paused && at < new Date(s.resumesAt as string)) continue
      all.push({ subscriptionId: s.id, name: s.name, date: localDate(at), amount: s.amount, customerId: s.customerId, at: at.getTime() })
    }
  }
  return all.sort((a, b) => a.at - b.at).map(({ customerId, at: _at, ...c }) => {
    const left = credit.get(customerId) ?? 0
    const used = Math.min(left, c.amount)
    credit.set(customerId, left - used)
    return { ...c, amount: c.amount - used }
  })
}

export interface MonthForecast { month: string; collected: number; toCome: number; total: number; charges: number }

export function forecastByMonth(subs: readonly SubscriptionFact[], invoices: readonly InvoiceFact[], now: Date): MonthForecast[] {
  const charges = expectedCharges(subs, now)
  const first = localMonth(now)
  return Array.from({ length: FORECAST_MONTHS }, (_, i) => {
    const month = addMonths(first, i)
    const mine = charges.filter(c => c.date.startsWith(month))
    const collected = i === 0 ? collectedIn(invoices, month).amount : 0
    const toCome = mine.reduce((sum, c) => sum + c.amount, 0)
    return { month, collected, toCome, total: collected + toCome, charges: mine.filter(c => c.amount > 0).length }
  })
}

/** Money kept in a month, by the day it was paid. */
export function collectedIn(invoices: readonly InvoiceFact[], month: string): { amount: number; payments: number } {
  const mine = invoices.filter(i => i.paidAt && i.kept > 0 && localMonth(i.paidAt) === month)
  return { amount: mine.reduce((sum, i) => sum + i.kept, 0), payments: mine.length }
}

export interface MonthActual { month: string; amount: number; payments: number; forecast: number | null }

/** The full months before this one, oldest first, beside the forecast kept for each. */
export function pastMonths(invoices: readonly InvoiceFact[], forecasts: ReadonlyMap<string, number>, now: Date): MonthActual[] {
  const current = localMonth(now)
  return Array.from({ length: HISTORY_MONTHS - 1 }, (_, i) => addMonths(current, i - (HISTORY_MONTHS - 1)))
    .map(month => ({ month, ...collectedIn(invoices, month), forecast: forecasts.get(month) ?? null }))
}

// ---- Charge days ----------------------------------------------

export interface ChargeDay { day: number; amount: number; names: string[] }

/** Days 1 to 31 with who is charged on each: monthly, paying subscriptions. */
export function chargeDays(subs: readonly SubscriptionFact[]): ChargeDay[] {
  const days: ChargeDay[] = Array.from({ length: 31 }, (_, i) => ({ day: i + 1, amount: 0, names: [] }))
  for (const s of subs) {
    if (!isPaying(s) || s.interval !== 'month') continue
    const d = days[Number(localDate(s.anchor).slice(8)) - 1] as ChargeDay
    d.amount += s.amount
    d.names.push(s.name)
  }
  days.forEach(d => d.names.sort((a, b) => a.localeCompare(b)))
  return days
}

// ---- Leakage --------------------------------------------------

export interface LeakRow {
  key: string
  name: string
  email: string | null
  monthly: number
  detail: string
  /** Has the member tag, or is let in by hosting, though they aren't paying. */
  hasAccess: boolean
  /** Set where an admin can record a decision. */
  memberId?: string
  decision?: Decision | null
}

export interface Leakage {
  /** Card failed and Stripe is still trying: there is time to act. */
  failing: LeakRow[]
  lostToCard: LeakRow[]
  paused: LeakRow[]
  noSubscription: LeakRow[]
  /** Marked free or paying another way. */
  settled: LeakRow[]
  freeMonths: LeakRow[]
  hostsCharged: LeakRow[]
  discounts: LeakRow[]
  /** Hosts paying nothing, which is the policy: a count, not a leak. */
  freeHosts: number
}

const mail = (e: string | null) => e?.trim().toLowerCase() || null
const holdsTemporaryTag = (tags: string[]) => tags.some(t => t.trim().toLowerCase() === 'temporary-member')

const shortDate = (at: string) => {
  const [y = 0, m = 1, d = 1] = localDate(at).split('-').map(Number)
  return new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: 'short', day: 'numeric', year: 'numeric' }).format(new Date(Date.UTC(y, m - 1, d)))
}
const daysBetween = (from: string, to: Date) =>
  Math.round((Date.parse(localDate(to)) - Date.parse(localDate(from))) / DAY_MS)

export function findLeakage(
  subs: readonly SubscriptionFact[],
  invoices: readonly InvoiceFact[],
  members: readonly MemberFact[],
  decisions: ReadonlyMap<string, Decision>,
  now: Date,
): Leakage {
  const live = subs.filter(isLive)
  const usual = usualAmount(subs)

  // The GHL contact first: a member's email here can differ from the one they paid with.
  const memberByContact = new Map(members.filter(m => m.contactId).map(m => [m.contactId as string, m]))
  const memberByEmail = new Map(members.filter(m => mail(m.email)).map(m => [mail(m.email) as string, m]))
  const memberOf = (s: SubscriptionFact) =>
    (s.contactId ? memberByContact.get(s.contactId) : undefined) ?? memberByEmail.get(mail(s.email) ?? '')
  const samePerson = (a: SubscriptionFact, b: SubscriptionFact) =>
    a.customerId === b.customerId || (!!a.contactId && a.contactId === b.contactId) || (!!mail(a.email) && mail(a.email) === mail(b.email))

  const invoicesOf = new Map<string, InvoiceFact[]>()
  for (const i of [...invoices].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    invoicesOf.set(i.subscriptionId, [...(invoicesOf.get(i.subscriptionId) ?? []), i])
  }
  const row = (s: SubscriptionFact, detail: string): LeakRow => {
    const m = memberOf(s)
    return {
      key: s.id, name: s.name, email: s.email, monthly: monthlyAmount(s), detail,
      hasAccess: !!m && (hasMembershipTag(m.tags) || hasHostMembership(m.tags) || holdsTemporaryTag(m.tags)),
    }
  }

  const failing = live.filter(isFailing).map(s => {
    const open = (invoicesOf.get(s.id) ?? []).filter(i => i.status === 'open').at(-1)
    if (!open) return row(s, 'Card failed. Stripe is still trying.')
    const days = daysBetween(open.createdAt, now)
    return row(s, `Card failed on the ${shortDate(open.createdAt)} charge, ${days === 0 ? 'today' : `${days} day${days === 1 ? '' : 's'} ago`}. Stripe is still trying.`)
  })

  // Only those who haven't come back on another subscription, once each.
  const lostToCard = subs
    .filter(s => s.status === 'canceled' && s.lostToFailedCard)
    .filter(s => !live.some(l => samePerson(l, s)))
    .sort((a, b) => (b.canceledAt ?? '').localeCompare(a.canceledAt ?? ''))
    .filter((s, i, all) => all.findIndex(o => samePerson(o, s)) === i)
    .map(s => {
      const owed = (invoicesOf.get(s.id) ?? []).filter(i => i.status === 'open').reduce((sum, i) => sum + i.amountDue, 0)
      return row(s, `Card failed, so Stripe canceled it${s.canceledAt ? ` on ${shortDate(s.canceledAt)}` : ''}.${owed ? ` ${dollars(owed)} still unpaid.` : ''}`)
    })

  const paused = live.filter(s => isRunning(s) && s.paused).map(s => {
    const lastPaid = (invoicesOf.get(s.id) ?? []).find(i => i.kept > 0 && i.paidAt)
    return row(s, [
      s.resumesAt ? `Resumes ${shortDate(s.resumesAt)}.` : 'No resume date.',
      lastPaid ? `Last paid ${shortDate(lastPaid.paidAt as string)}.` : `No payment kept in the last ${HISTORY_MONTHS} months.`,
    ].join(' '))
  })

  const subscribed = new Set(live.map(s => memberOf(s)?.id).filter(Boolean))
  const without = members.filter(m => !subscribed.has(m.id) && !m.isAdmin)
  const free = without.filter(m => hasHostTag(m.tags))
  const unpaid = without
    .filter(m => !hasHostTag(m.tags) && (hasMembershipTag(m.tags) || holdsTemporaryTag(m.tags)))
    .map((m): LeakRow => ({
      key: m.id, memberId: m.id, name: m.name || m.email || 'No name', email: m.email, monthly: usual,
      detail: holdsTemporaryTag(m.tags) ? 'Temporary member tag, no subscription.' : 'Member tag, no subscription.',
      hasAccess: true, decision: decisions.get(m.id) ?? null,
    }))
  const isSettled = (r: LeakRow) => r.decision === 'free' || r.decision === 'pays_elsewhere'

  const freeMonths = live.filter(isRunning).flatMap(s => {
    const zero = (invoicesOf.get(s.id) ?? []).filter(i => i.status === 'paid' && i.total <= 0)
    if (!zero.length) return []
    const coupons = [...new Set(zero.map(i => i.coupon).filter(Boolean))].join(', ')
    const list = zero.map(i => shortDate(i.createdAt)).reverse().join(' and ')
    return [{ s, n: zero.length, r: row(s, `${zero.length === 1 ? 'Billed $0' : `Billed $0 ${zero.length} times`}: ${list}${coupons ? ` (coupon ${coupons})` : ''}.${s.credit > 0 ? ` ${dollars(s.credit)} credit still to use.` : ''}`) }]
  }).sort((a, b) => b.n - a.n || a.r.name.localeCompare(b.r.name)).map(x => x.r)

  const byName = (a: LeakRow, b: LeakRow) => Number(b.hasAccess) - Number(a.hasAccess) || a.name.localeCompare(b.name)
  return {
    failing,
    lostToCard,
    paused: paused.sort(byName),
    noSubscription: unpaid.filter(r => !isSettled(r)).sort(byName),
    settled: unpaid.filter(isSettled).map(r => ({ ...r, monthly: 0 })).sort(byName),
    freeMonths,
    hostsCharged: live.filter(isPaying).filter(s => { const m = memberOf(s); return !!m && hasHostTag(m.tags) })
      .map(s => row(s, 'Tagged as a host, and still charged.')).sort(byName),
    discounts: live.filter(s => isPaying(s) && s.hasStripeDiscount)
      .map(s => row(s, 'Has a discount in Stripe, so the forecast may be too high.')).sort(byName),
    freeHosts: free.length,
  }
}

/** The commonest monthly amount among paying members, in cents. */
export function usualAmount(subs: readonly SubscriptionFact[]): number {
  const counts = new Map<number, number>()
  for (const s of subs.filter(isPaying)) counts.set(monthlyAmount(s), (counts.get(monthlyAmount(s)) ?? 0) + 1)
  return [...counts].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0] ?? 0
}

export function dollars(cents: number): string {
  return (cents / 100).toLocaleString('en-US', { style: 'currency', currency: 'USD', minimumFractionDigits: cents % 100 ? 2 : 0 })
}

// ---- The whole report ------------------------------------------

export interface RevenueReport {
  asOf: string
  /** False when the key is a Stripe test key. */
  live: boolean
  paying: number
  /** What the paying members come to in a normal month, in cents. */
  perMonth: number
  forecast: MonthForecast[]
  past: MonthActual[]
  days: ChargeDay[]
  leakage: Leakage
}

export function buildReport(input: {
  subs: readonly SubscriptionFact[]
  invoices: readonly InvoiceFact[]
  members: readonly MemberFact[]
  decisions: ReadonlyMap<string, Decision>
  forecasts: ReadonlyMap<string, number>
  live: boolean
  now: Date
}): RevenueReport {
  const paying = input.subs.filter(isPaying)
  return {
    asOf: input.now.toISOString(),
    live: input.live,
    paying: paying.length,
    perMonth: paying.reduce((sum, s) => sum + monthlyAmount(s), 0),
    forecast: forecastByMonth(input.subs, input.invoices, input.now),
    past: pastMonths(input.invoices, input.forecasts, input.now),
    days: chargeDays(input.subs),
    leakage: findLeakage(input.subs, input.invoices, input.members, input.decisions, input.now),
  }
}

/** The leakage lists in the order they're shown and downloaded. */
export const LEAK_GROUPS: { key: Exclude<keyof Leakage, 'freeHosts'>; label: string }[] = [
  { key: 'failing', label: 'Card failing now' },
  { key: 'lostToCard', label: 'Lost to a failed card' },
  { key: 'paused', label: 'Paused' },
  { key: 'noSubscription', label: 'No subscription' },
  { key: 'freeMonths', label: 'Billed at $0' },
  { key: 'hostsCharged', label: 'Host still charged' },
  { key: 'discounts', label: 'Discount in Stripe' },
  { key: 'settled', label: 'Settled' },
]
