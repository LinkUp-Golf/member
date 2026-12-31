export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store' // else Supabase reads are cached for a year (CLAUDE.md, gotcha 7)

// GET /api/cron/partner-trials
// Runs daily at 16:00 UTC, 8 or 9 AM in San Diego (vercel.json; public in
// middleware, checks CRON_SECRET).
//
// Every active partner trial (src/lib/partners/trial.ts, BabesGolf first):
//   - she has become a member  → marked converted, the trial tag taken off,
//                                 nothing sent;
//   - her month is over        → the trial tag taken off (she's a guest from
//                                 her next request), marked ended, and emailed
//                                 partnerTrialEnded, inviting her to join;
//   - 5 days or fewer to go    → emailed partnerTrialEnding, once.
// Each step is claimed on the row before anything is sent, so a rerun never
// sends twice. GHL unreachable leaves that trial for tomorrow.
// `?dry=1` reports without changing or sending anything; `?now=<ISO>` runs as
// of another moment (testing on staging).

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getContactByIdStrict, removeContactTagsStrict } from '@/lib/ghl/client'
import { hasMembershipTag } from '@/lib/ghl/tags'
import { syncMemberByContactId } from '@/lib/sync'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { sendNotificationEmail } from '@/lib/email/send'
import { NotificationTemplates } from '@/lib/push'
import { lastTrialDay, partnerConfig, partnerName, trialStep, type TrialStep } from '@/lib/partners/trial'
import { logger } from '@/lib/logger'

interface TrialRow {
  id: string
  partner: string
  first_name: string
  email: string
  ghl_contact_id: string | null
  status: string
  expires_on: string
  reminder_sent_at: string | null
}

export async function GET(request: NextRequest) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  }
  const dry = request.nextUrl.searchParams.get('dry') === '1'
  const nowParam = request.nextUrl.searchParams.get('now')
  const now = nowParam && !Number.isNaN(Date.parse(nowParam)) ? new Date(nowParam) : new Date()
  const today = todayAtVenue(AVIARA_TIMEZONE, now)
  const admin = createAdminClient()
  const log = logger.child({ action: 'cron.partner_trials' })

  const { data, error } = await admin
    .from('partner_trials')
    .select('id, partner, first_name, email, ghl_contact_id, status, expires_on, reminder_sent_at')
    .eq('status', 'active')
  if (error) {
    log.error('Trials unreadable', { errorMessage: error.message })
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  const done: { id: string; step: TrialStep }[] = []
  let failed = 0

  for (const trial of (data ?? []) as TrialRow[]) {
    try {
      const partner = partnerConfig(trial.partner)
      const name = partnerName(trial.partner)
      // A trial whose GHL contact was never made has nothing to take off.
      const contact = trial.ghl_contact_id ? await getContactByIdStrict(trial.ghl_contact_id) : null
      const step = trialStep(trial, today, hasMembershipTag(contact?.tags ?? []))
      if (!step) continue
      done.push({ id: trial.id, step })
      if (dry) continue

      if (step === 'remind') {
        const { data: claimed } = await admin
          .from('partner_trials')
          .update({ reminder_sent_at: now.toISOString() })
          .eq('id', trial.id)
          .is('reminder_sent_at', null)
          .select('id')
        if (claimed?.length) {
          await sendNotificationEmail([trial.email], NotificationTemplates.partnerTrialEnding(name, trial.first_name, lastTrialDay(trial.expires_on)))
        }
        continue
      }

      // Converted or ended: the tag comes off first (doing it twice is
      // harmless), so a GHL failure leaves the trial active for tomorrow
      // rather than marked ended with her access still on. Then the claim,
      // which is what makes the email go once.
      if (contact && partner) {
        await removeContactTagsStrict(contact.id, [partner.trialTag])
        // The app hears now rather than at her next request or tonight's sync.
        const tags = (contact.tags ?? []).filter(t => t.trim().toLowerCase() !== partner.trialTag)
        await syncMemberByContactId({ contact: { ...contact, tags }, ctx: { supabase: admin, requestId: `partner-trials-${trial.id}` } })
      }
      const { data: claimed } = await admin
        .from('partner_trials')
        .update({ status: step === 'converted' ? 'converted' : 'ended', ended_at: now.toISOString() })
        .eq('id', trial.id)
        .eq('status', 'active')
        .select('id')
      if (!claimed?.length) continue
      if (step === 'end') {
        await sendNotificationEmail([trial.email], NotificationTemplates.partnerTrialEnded(name, trial.first_name))
      }
    } catch (err) {
      failed++
      log.warn('Trial left for the next run', { errorMessage: String(err), metadata: { trial_id: trial.id } })
    }
  }

  const count = (s: TrialStep) => done.filter(d => d.step === s).length
  const summary = { ok: true, dry, today, reminded: count('remind'), ended: count('end'), converted: count('converted'), failed }
  log.info('partner-trials complete', { metadata: summary })
  return NextResponse.json(summary)
}
