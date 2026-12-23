// Puts the revenue report together: Stripe's facts, the app's members, and
// what's kept in the database. Service role: callers are admin or cron gated.

import type { createAdminClient } from '@/lib/supabase-server'
import { logger } from '@/lib/logger'
import { buildReport, isDecision, type Decision, type MemberFact, type RevenueReport } from './rules'
import { isLiveKey, readStripe } from './stripe'

type Admin = ReturnType<typeof createAdminClient>

export interface LoadedReport extends RevenueReport {
  /** False until migration 20261223000001 has been run. */
  canDecide: boolean
}

export async function loadRevenueReport(admin: Admin, now = new Date()): Promise<LoadedReport> {
  const [{ subs, invoices }, members, decisions, forecasts] = await Promise.all([
    readStripe(now),
    loadMembers(admin),
    admin.from('membership_billing_decisions').select('member_id, decision'),
    admin.from('membership_revenue_forecasts').select('month, expected_cents'),
  ])
  // The money is still worth showing without these two.
  for (const { error } of [decisions, forecasts]) {
    if (error) logger.warn('Revenue table not read', { action: 'revenue.table_unread', errorMessage: error.message })
  }
  const report = buildReport({
    subs,
    invoices,
    members,
    decisions: new Map((decisions.data ?? []).filter(d => isDecision(d.decision)).map(d => [d.member_id as string, d.decision as Decision])),
    forecasts: new Map((forecasts.data ?? []).map(f => [(f.month as string).slice(0, 7), f.expected_cents as number])),
    live: isLiveKey(),
    now,
  })
  return { ...report, canDecide: !decisions.error }
}

async function loadMembers(admin: Admin): Promise<MemberFact[]> {
  const { data, error } = await admin
    .from('members')
    .select('id, first_name, last_name, email, ghl_contact_id, ghl_tags, is_admin')
  // Without the members every payer would look like a stranger, so this one fails.
  if (error) throw new Error(error.message)
  return (data ?? []).map(m => ({
    id: m.id,
    name: `${m.first_name ?? ''} ${m.last_name ?? ''}`.replace(/\s+/g, ' ').trim(),
    email: m.email,
    contactId: m.ghl_contact_id,
    tags: m.ghl_tags ?? [],
    isAdmin: !!m.is_admin,
  }))
}
