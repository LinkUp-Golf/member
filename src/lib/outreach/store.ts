// External Outreach — reads and writes (service role; both tables have RLS on
// and no policies). Rules in ./rules.ts.
//
//   logRequest     every form sent, Discuss included: the log the admin downloads.
//   startPeriod    Start / Renew: a period row, then its $500 Stripe invoice
//                  (send_invoice, due in 7 days, finalized by us, our email —
//                  the same way late-cancellation fees are invoiced), then the
//                  member and the admins told. Stripe failing keeps the period
//                  (status 'pending', failure_reason) and the admins are told
//                  to invoice it by hand; the member still hears.
//   endService     the member's choice at renewal.
//   settlePeriod   the Stripe webhook: invoice.paid / invoice.voided.

import type { SupabaseClient } from '@supabase/supabase-js'
import { getStripe } from '@/lib/stripe/client'
import { ensureCustomer } from '@/lib/stripe/customers'
import { NotificationTemplates } from '@/lib/push'
import { notifyAdmins, notifyMember } from '@/lib/notify'
import { logger } from '@/lib/logger'
import {
  OUTREACH_DAYS_UNTIL_DUE,
  OUTREACH_METADATA_KEY,
  OUTREACH_PRICE_USD,
  describeIcp,
  invoiceLine,
  latestPeriod,
  type Icp,
  type OutreachAction,
  type PeriodStatus,
  type RequestRow,
} from './rules'

export interface PeriodRow {
  id: string
  member_id: string
  request_id: string | null
  amount: number
  status: PeriodStatus
  started_at: string
  invoice_url: string | null
  invoice_number: string | null
  stripe_invoice_id: string | null
  renewal_email_sent_at: string | null
  ended_at: string | null
}

const PERIOD_COLUMNS =
  'id, member_id, request_id, amount, status, started_at, invoice_url, invoice_number, stripe_invoice_id, renewal_email_sent_at, ended_at'

const REQUEST_COLUMNS =
  'id, created_at, member_name, member_email, action, industries, industry_other, size_metric, company_sizes, roles, role_other, experience, message'

async function memberName(admin: SupabaseClient, memberId: string): Promise<{ name: string; email: string; first: string }> {
  const { data } = await admin.from('members').select('first_name, last_name, email').eq('id', memberId).maybeSingle()
  const first = (data?.first_name as string | null) ?? ''
  const name = `${first} ${(data?.last_name as string | null) ?? ''}`.trim()
  const email = (data?.email as string | null) ?? ''
  return { name: name || email, email, first }
}

export async function logRequest(
  admin: SupabaseClient,
  memberId: string,
  action: OutreachAction,
  icp: Icp,
): Promise<{ id: string; name: string }> {
  const who = await memberName(admin, memberId)
  const { data, error } = await admin
    .from('external_outreach_requests')
    .insert({
      member_id: memberId,
      member_name: who.name,
      member_email: who.email,
      action,
      industries: icp.industries,
      industry_other: icp.industry_other || null,
      size_metric: icp.size_metric,
      company_sizes: icp.company_sizes,
      roles: icp.roles,
      role_other: icp.role_other || null,
      experience: icp.experience,
      message: icp.message || null,
    })
    .select('id')
    .single()
  if (error || !data) throw new Error(`log: ${error?.message ?? 'no row'}`)
  return { id: data.id as string, name: who.name }
}

function asIcp(row: Record<string, unknown>): Icp {
  return {
    industries: (row.industries as string[] | null) ?? [],
    industry_other: (row.industry_other as string | null) ?? '',
    size_metric: row.size_metric === 'revenue' ? 'revenue' : 'employees',
    company_sizes: (row.company_sizes as string[] | null) ?? [],
    roles: (row.roles as string[] | null) ?? [],
    role_other: (row.role_other as string | null) ?? '',
    experience: (row.experience as string[] | null) ?? [],
    message: (row.message as string | null) ?? '',
  }
}

/** Every request in the log, newest first, for the admin screen and CSV. */
export async function loadRequests(admin: SupabaseClient): Promise<(RequestRow & { id: string })[]> {
  const { data, error } = await admin
    .from('external_outreach_requests')
    .select(REQUEST_COLUMNS)
    .order('created_at', { ascending: false })
    .limit(5000)
  if (error) throw new Error(`requests: ${error.message}`)
  return (data ?? []).map(r => ({
    ...asIcp(r),
    id: r.id as string,
    created_at: r.created_at as string,
    member_name: (r.member_name as string) ?? '',
    member_email: (r.member_email as string) ?? '',
    action: r.action as OutreachAction,
  }))
}

/** The member's most recent ICP: what the form starts from. */
export async function loadLastIcp(admin: SupabaseClient, memberId: string): Promise<Icp | null> {
  const { data } = await admin
    .from('external_outreach_requests')
    .select(REQUEST_COLUMNS)
    .eq('member_id', memberId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  return data ? asIcp(data) : null
}

export async function loadPeriods(admin: SupabaseClient, memberId?: string): Promise<PeriodRow[]> {
  let q = admin.from('external_outreach_periods').select(PERIOD_COLUMNS).order('started_at', { ascending: false })
  if (memberId) q = q.eq('member_id', memberId)
  const { data, error } = await q
  if (error) throw new Error(`periods: ${error.message}`)
  return (data ?? []) as PeriodRow[]
}

export async function loadLatestPeriod(admin: SupabaseClient, memberId: string): Promise<PeriodRow | null> {
  return latestPeriod(await loadPeriods(admin, memberId))
}

/**
 * Starts (or renews) the service: a period, its invoice, the notices.
 * Returns the period with the invoice page where there is one.
 */
export async function startPeriod(
  admin: SupabaseClient,
  memberId: string,
  requestId: string,
  memberLabel: string,
  icp: Icp,
  renewal: boolean,
): Promise<PeriodRow> {
  const startedAt = new Date()
  const { data: inserted, error } = await admin
    .from('external_outreach_periods')
    .insert({
      member_id: memberId,
      request_id: requestId,
      amount: OUTREACH_PRICE_USD,
      status: 'pending',
      started_at: startedAt.toISOString(),
    })
    .select(PERIOD_COLUMNS)
    .single()
  if (error || !inserted) throw new Error(`period: ${error?.message ?? 'no row'}`)
  let period = inserted as PeriodRow

  const stripe = getStripe()
  try {
    if (!stripe) throw new Error('stripe_unavailable')
    const metadata = { [OUTREACH_METADATA_KEY]: period.id, member_id: memberId }
    const customer = await ensureCustomer(stripe, admin, memberId)
    const draft = await stripe.invoices.create(
      {
        customer,
        collection_method: 'send_invoice',
        days_until_due: OUTREACH_DAYS_UNTIL_DUE,
        currency: 'usd',
        auto_advance: false, // we finalize it, and our email is the one that goes out
        pending_invoice_items_behavior: 'exclude',
        description: renewal ? 'LinkUp Golf External Outreach, renewal.' : 'LinkUp Golf External Outreach.',
        metadata,
      },
      { idempotencyKey: `linkup-outreach-invoice-${period.id}` },
    )
    await admin.from('external_outreach_periods').update({ stripe_invoice_id: draft.id }).eq('id', period.id)
    await stripe.invoiceItems.create(
      {
        customer,
        invoice: draft.id as string,
        amount: OUTREACH_PRICE_USD * 100,
        currency: 'usd',
        description: invoiceLine(startedAt),
        metadata,
      },
      { idempotencyKey: `linkup-outreach-invoice-item-${period.id}` },
    )
    const invoice = await stripe.invoices.finalizeInvoice(draft.id as string, { auto_advance: false })
    const { data: updated } = await admin
      .from('external_outreach_periods')
      .update({
        status: 'invoiced',
        stripe_invoice_id: invoice.id,
        invoice_url: invoice.hosted_invoice_url ?? null,
        invoice_number: invoice.number ?? null,
        failure_reason: null,
      })
      .eq('id', period.id)
      .select(PERIOD_COLUMNS)
      .single()
    if (updated) period = updated as PeriodRow
  } catch (err) {
    const message = (err as Error).message
    logger.warn('External outreach invoice not issued', {
      action: 'external_outreach.invoice_failed',
      metadata: { period_id: period.id, error: message },
    })
    await admin
      .from('external_outreach_periods')
      .update({ failure_reason: message === 'stripe_unavailable' ? message : 'invoice_failed' })
      .eq('id', period.id)
  }

  void notifyMember(memberId, NotificationTemplates.externalOutreachInvoice(period.invoice_url, renewal)).catch(() => {})
  const what = renewal ? 'renewed External Outreach' : 'started External Outreach'
  const invoiceNote = period.invoice_url ? '' : '. The Stripe invoice could not be issued: send it by hand'
  void notifyAdmins(
    NotificationTemplates.externalOutreachForAdmins(memberLabel, what, describeIcp(icp) + invoiceNote),
  ).catch(() => {})

  return period
}

/** The member ends the service. The latest live period is marked ended. */
export async function endService(admin: SupabaseClient, memberId: string, memberLabel: string): Promise<boolean> {
  const latest = await loadLatestPeriod(admin, memberId)
  if (!latest || !['pending', 'invoiced', 'paid'].includes(latest.status)) return false
  await admin
    .from('external_outreach_periods')
    .update({ status: 'ended', ended_at: new Date().toISOString() })
    .eq('id', latest.id)
  void notifyAdmins(
    NotificationTemplates.externalOutreachForAdmins(memberLabel, 'ended External Outreach', 'Stop their outreach'),
  ).catch(() => {})
  return true
}

/**
 * The Stripe webhook. Paid: marked paid and a receipt sent, only on the
 * delivery that moved it. Voided: the period is void (an admin's way to let
 * one go, as with fees).
 */
export async function settlePeriod(admin: SupabaseClient, periodId: string, how: 'paid' | 'void'): Promise<void> {
  const { data } = await admin
    .from('external_outreach_periods')
    .update({ status: how })
    .eq('id', periodId)
    .in('status', how === 'paid' ? ['pending', 'invoiced'] : ['pending', 'invoiced', 'paid'])
    .select('member_id')
  const memberId = data?.[0]?.member_id as string | undefined
  if (how === 'paid' && memberId) {
    void notifyMember(memberId, NotificationTemplates.externalOutreachPaid()).catch(() => {})
  }
}
