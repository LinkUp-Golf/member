// Changing the card a membership is charged to. Server-only. Rules: ./rules.
//
// The member types the card on Stripe's own page (a Checkout session in setup
// mode), so no card number touches the app. Stripe's customer portal was not
// used: it changes the customer's default card, while a subscription can be
// tied to a card of its own, and it doesn't promise to take a missed payment.
// Here the new card is put on the subscription itself and then the missed
// invoices the member was shown are paid with it.
//
// finishCardUpdate runs twice for most sessions, from the page the member
// returns to and from the webhook, so every step is safe to repeat.

import type Stripe from 'stripe'
import { getStripe } from '@/lib/stripe/client'
import { toSubscriptionFact } from '@/lib/revenue/stripe'
import { dollars } from '@/lib/revenue/rules'
import { createAdminClient } from '@/lib/supabase-server'
import { findBillingMember, restoreMembership } from './restore'
import { NotificationTemplates, sendPushToMember } from '@/lib/push'
import { sendNotificationEmail } from '@/lib/email/send'
import { logger } from '@/lib/logger'
import {
  billingState, canUpdateCard, CARD_EMAILED_KEY, CARD_INVOICES_KEY, CARD_RESULT_KEY, CARD_SUBSCRIPTION_KEY, CARD_TRIED_KEY,
  checkoutMessage, describeBilling, isCardResult, missedToCharge, NO_BILLING, pickSubscription, total, wasMissed,
  type BillingState, type CardFact, type CardResult, type MembershipBilling, type MissedInvoice,
} from './rules'
import { cardLinkToken, UPDATE_CARD_PATH } from './link'

const idOf = (v: string | { id: string } | null | undefined) => (typeof v === 'string' ? v : v?.id ?? null)

/** Every subscription that's this member's: by GHL contact, then by email. */
async function subscriptionsOf(stripe: Stripe, member: { email: string | null; contactId: string | null }): Promise<Stripe.Subscription[]> {
  const [byContact, customers] = await Promise.all([
    member.contactId && /^\w+$/.test(member.contactId)
      ? stripe.subscriptions.search({ query: `metadata['contactId']:'${member.contactId}'`, limit: 20, expand: ['data.customer'] })
      : null,
    member.email ? stripe.customers.list({ email: member.email, limit: 10 }) : null,
  ])
  const byEmail = await Promise.all((customers?.data ?? []).map(c =>
    stripe.subscriptions.list({ customer: c.id, status: 'all', limit: 20, expand: ['data.customer'] })))
  const found = [...(byContact?.data ?? []), ...byEmail.flatMap(l => l.data)]
  return [...new Map(found.map(s => [s.id, s])).values()]
}

async function openInvoices(stripe: Stripe, subscriptionId: string): Promise<MissedInvoice[]> {
  const { data } = await stripe.invoices.list({ subscription: subscriptionId, status: 'open', limit: 10 })
  // Oldest first: that's the order they're paid in.
  return data.filter(i => i.id).reverse().map(i => ({ id: i.id as string, amountDue: i.amount_remaining }))
}

/** The card Stripe would charge: the subscription's own, else the customer's. */
async function cardOf(stripe: Stripe, s: Stripe.Subscription): Promise<CardFact | null> {
  const customer = typeof s.customer === 'object' && !s.customer.deleted ? s.customer : null
  const method = idOf(s.default_payment_method) ?? (s.default_source ? null : idOf(customer?.invoice_settings?.default_payment_method))
  if (!method) return null
  const { card } = await stripe.paymentMethods.retrieve(method)
  return card ? { brand: card.brand, last4: card.last4, expMonth: card.exp_month, expYear: card.exp_year } : null
}

async function memberSubscription(stripe: Stripe, memberId: string): Promise<Stripe.Subscription | null> {
  const { data, error } = await createAdminClient().from('members').select('email, ghl_contact_id').eq('id', memberId).single()
  if (error) throw new Error(error.message)
  const subs = await subscriptionsOf(stripe, { email: data.email, contactId: data.ghl_contact_id })
  const picked = pickSubscription(subs.map(toSubscriptionFact))
  return subs.find(s => s.id === picked?.id) ?? null
}

/** How a member's payment stands, for someone who can't sign in (./lapsed). */
export async function billingStateOf(memberId: string): Promise<{ state: BillingState; subscriptionId: string | null }> {
  const stripe = getStripe()
  const s = stripe ? await memberSubscription(stripe, memberId) : null
  return { state: billingState(s ? toSubscriptionFact(s) : null), subscriptionId: s?.id ?? null }
}

/** What /more/payments shows. */
export async function loadBilling(memberId: string): Promise<MembershipBilling> {
  const stripe = getStripe()
  if (!stripe) return NO_BILLING
  const s = await memberSubscription(stripe, memberId)
  if (!s) return NO_BILLING
  const fact = toSubscriptionFact(s)
  const [open, card] = await Promise.all([
    billingState(fact) === 'failing' ? openInvoices(stripe, s.id) : [],
    // Only a label; the button matters more.
    cardOf(stripe, s).catch(() => null),
  ])
  return describeBilling(fact, open, card)
}

/** Stripe's page for a new card, or null when the subscription can't take one. */
async function startFor(stripe: Stripe, s: Stripe.Subscription, cancelPath: string): Promise<string | null> {
  const state = billingState(toSubscriptionFact(s))
  const customer = idOf(s.customer)
  if (!canUpdateCard(state) || !customer) return null
  const missed = missedToCharge(state, state === 'failing' ? await openInvoices(stripe, s.id) : [])
  const app = (process.env.NEXT_PUBLIC_APP_URL ?? '').replace(/\/$/, '')
  const session = await stripe.checkout.sessions.create({
    mode: 'setup',
    customer,
    allowed_payment_method_types: ['card'],
    metadata: { [CARD_SUBSCRIPTION_KEY]: s.id, [CARD_INVOICES_KEY]: missed.map(i => i.id).join(',') },
    custom_text: { submit: { message: checkoutMessage(state, total(missed)) } },
    success_url: `${app}${UPDATE_CARD_PATH}?session_id={CHECKOUT_SESSION_ID}`,
    cancel_url: `${app}${cancelPath}`,
  })
  return session.url
}

export async function startForMember(memberId: string): Promise<string | null> {
  const stripe = getStripe()
  if (!stripe) return null
  const s = await memberSubscription(stripe, memberId)
  return s ? startFor(stripe, s, '/more/payments') : null
}

/** From the emailed link; the caller has checked the token. */
export async function startForSubscription(subscriptionId: string, token: string): Promise<string | null> {
  const stripe = getStripe()
  if (!stripe) return null
  const s = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['customer'] })
  return startFor(stripe, s, `${UPDATE_CARD_PATH}?t=${encodeURIComponent(token)}`)
}

export interface FinishedCard {
  result: CardResult
  /** Stripe's page for the missed payment, when the new card was declined. */
  payUrl: string | null
}

/**
 * Puts the card from a finished session on the subscription and pays what the
 * member was shown. Null when the session isn't one of ours or isn't finished.
 */
export async function finishCardUpdate(sessionId: string): Promise<FinishedCard | null> {
  const stripe = getStripe()
  if (!stripe) return null
  const session = await stripe.checkout.sessions.retrieve(sessionId, { expand: ['setup_intent'] })
  const subscriptionId = session.metadata?.[CARD_SUBSCRIPTION_KEY]
  if (session.mode !== 'setup' || session.status !== 'complete' || !subscriptionId) return null

  const invoiceIds = (session.metadata?.[CARD_INVOICES_KEY] ?? '').split(',').filter(Boolean)
  const done = session.metadata?.[CARD_RESULT_KEY]
  // Applied already: an old session opened again must not put an old card back.
  if (isCardResult(done)) return done === 'declined' ? afterDecline(stripe, invoiceIds) : { result: done, payUrl: null }

  const intent = typeof session.setup_intent === 'object' ? session.setup_intent : null
  const card = idOf(intent?.payment_method)
  if (!card) throw new Error('Finished card session has no card')

  const s = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['customer'] })
  const state = billingState(toSubscriptionFact(s))
  let finished: FinishedCard
  if (!canUpdateCard(state)) {
    finished = { result: 'ended', payUrl: null }
  } else {
    await stripe.subscriptions.update(s.id, { default_payment_method: card })
    const customer = idOf(s.customer)
    if (customer) await stripe.customers.update(customer, { invoice_settings: { default_payment_method: card } })
    finished = state === 'paused' ? { result: 'saved', payUrl: null } : await payMissed(stripe, session.id, invoiceIds, card)
  }
  await stripe.checkout.sessions.update(session.id, { metadata: { [CARD_RESULT_KEY]: finished.result } })
  if (finished.result === 'paid') {
    // So they can go straight in. If it fails, invoice.paid does it (restoreAfterPayment).
    await restoreIfActive(stripe, subscriptionId).catch(err =>
      logger.error('Membership not restored yet', { action: 'billing.restore_failed', metadata: { subscriptionId, error: (err as Error).message } }))
  }
  logger.info('Membership card updated', { action: 'billing.card_updated', metadata: { subscriptionId, result: finished.result } })
  return finished
}

async function restoreIfActive(stripe: Stripe, subscriptionId: string): Promise<void> {
  const fact = toSubscriptionFact(await stripe.subscriptions.retrieve(subscriptionId, { expand: ['customer'] }))
  if (billingState(fact) === 'active') await restoreMembership(fact)
}

/**
 * An invoice was paid (webhook invoice.paid). If it's a membership payment that
 * had failed, however it was paid in the end, the member's access comes back.
 */
export async function restoreAfterPayment(invoiceId: string): Promise<void> {
  const stripe = getStripe()
  if (!stripe) return
  const invoice = await stripe.invoices.retrieve(invoiceId)
  const subscriptionId = idOf(invoice.parent?.subscription_details?.subscription)
  if (!subscriptionId || !wasMissed({ attemptCount: invoice.attempt_count, metadata: invoice.metadata })) return
  await restoreIfActive(stripe, subscriptionId)
}

async function payMissed(stripe: Stripe, sessionId: string, invoiceIds: string[], card: string): Promise<FinishedCard> {
  for (const id of invoiceIds) {
    const before = await stripe.invoices.retrieve(id)
    if (before.status !== 'open') continue
    await stripe.invoices.update(id, { metadata: { [CARD_TRIED_KEY]: sessionId } })
    try {
      // Keyed on the session: the page and the webhook can't charge it twice.
      await stripe.invoices.pay(id, { payment_method: card }, { idempotencyKey: `linkup-card-${sessionId}-${id}` })
    } catch (err) {
      const after = await stripe.invoices.retrieve(id)
      if (after.status === 'paid') continue
      const { type, code } = err as { type?: string; code?: string }
      // Declined, or the bank wants the member to approve it themselves.
      if (type === 'StripeCardError' || code === 'invoice_payment_intent_requires_action') {
        return { result: 'declined', payUrl: after.hosted_invoice_url ?? null }
      }
      throw err
    }
  }
  return { result: invoiceIds.length ? 'paid' : 'saved', payUrl: null }
}

async function afterDecline(stripe: Stripe, invoiceIds: string[]): Promise<FinishedCard> {
  const invoices = await Promise.all(invoiceIds.map(id => stripe.invoices.retrieve(id)))
  const open = invoices.find(i => i.status === 'open')
  return open ? { result: 'declined', payUrl: open.hosted_invoice_url ?? null } : { result: 'paid', payUrl: null }
}

/**
 * A membership charge failed (webhook invoice.payment_failed): push and email
 * the member the link, once per invoice however often Stripe retries it.
 */
export async function tellCardFailed(invoiceId: string): Promise<void> {
  const stripe = getStripe()
  if (!stripe) return
  const invoice = await stripe.invoices.retrieve(invoiceId)
  const subscriptionId = idOf(invoice.parent?.subscription_details?.subscription)
  // The first payment fails on GHL's checkout, in front of the person paying.
  if (!subscriptionId || invoice.billing_reason === 'subscription_create') return
  if (invoice.status !== 'open' || invoice.metadata?.[CARD_EMAILED_KEY]) return

  const s = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['customer'] })
  const fact = toSubscriptionFact(s)
  const token = cardLinkToken(s.id)
  const state = billingState(fact)
  if ((state !== 'failing' && state !== 'active') || !token) return

  // The member's address in the app first: it can differ from the one they paid with.
  const member = await findBillingMember(fact)
  const address = member?.email ?? fact.email
  if (!address) return

  // Marked before sending, so a repeated delivery can't send it twice.
  await stripe.invoices.update(invoiceId, { metadata: { [CARD_EMAILED_KEY]: new Date().toISOString() } })
  const payload = NotificationTemplates.membershipPaymentFailed(
    dollars(invoice.amount_remaining), `${UPDATE_CARD_PATH}?t=${encodeURIComponent(token)}`)
  await Promise.all([
    sendNotificationEmail([address], payload),
    member ? sendPushToMember(member.id, payload) : null,
  ])
}
