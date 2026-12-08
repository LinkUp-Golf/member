// ============================================================
// Signing up for a partner's free month (POST /api/join/[partner]).
//
// In order, so nothing half-happens:
//   1. The code: this partner's, and open today.
//   2. The GHL contact by email: a member already is refused (sign in
//      instead); one already carrying the trial tag has had it.
//   3. The trial row. Its unique indexes on email and on phone are what make
//      it one trial per person, a race between two tabs included.
//   4. The GHL contact made or found, and given the trial tag (access) and the
//      source tag (where they came from). If GHL fails the row is deleted, so
//      they can try again.
//   5. The welcome email.
//
// No member row is made here: the first sign-in makes it, as it does for
// anyone with a GHL contact. The trial is found from the member by
// ghl_contact_id.
//
// Server-only — NEVER import this file in a Client Component.
// ============================================================

import { createAdminClient } from '@/lib/supabase-server'
import { getContactByEmail, createContact, addContactTagsStrict, updateContact } from '@/lib/ghl/client'
import { hasMembershipTag, partnerTrialOf } from '@/lib/ghl/tags'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { sendNotificationEmail } from '@/lib/email/send'
import { NotificationTemplates } from '@/lib/push'
import { logger } from '@/lib/logger'
import {
  codeIsOpen,
  lastTrialDay,
  normaliseCode,
  normaliseEmail,
  normalisePhone,
  trialExpiresOn,
  type PartnerConfig,
  type SignupInput,
  type SignupRefusal,
} from './trial'

export type SignupResult =
  | { ok: true; lastDay: string }
  | { ok: false; refusal: SignupRefusal }
  | { ok: false; failed: true }

export async function signUpForTrial(partner: PartnerConfig, input: SignupInput): Promise<SignupResult> {
  const admin = createAdminClient()
  const today = todayAtVenue(AVIARA_TIMEZONE)
  const log = logger.child({ action: 'partner_trial.signup', metadata: { partner: partner.key } })

  // 1. The code.
  const { data: codes, error: codeError } = await admin
    .from('partner_trial_codes')
    .select('id, partner, code, issued_on, valid_until')
    .eq('partner', partner.key)
  if (codeError) {
    log.error('Codes unreadable', { errorMessage: codeError.message })
    return { ok: false, failed: true }
  }
  const code = (codes ?? []).find(c => normaliseCode(c.code as string) === normaliseCode(input.code))
  if (!code) return { ok: false, refusal: 'bad_code' }
  if (!codeIsOpen(code as { issued_on: string; valid_until: string }, today)) return { ok: false, refusal: 'code_closed' }

  // 2. Who they already are in GHL.
  const existing = await getContactByEmail(input.email)
  const existingTags = existing?.tags ?? []
  if (hasMembershipTag(existingTags)) return { ok: false, refusal: 'already_member' }
  if (partnerTrialOf(existingTags) === partner.key) return { ok: false, refusal: 'already_had_trial' }

  // 3. The trial row: one per person, by email or phone.
  const expiresOn = trialExpiresOn(today)
  const { data: row, error: insertError } = await admin
    .from('partner_trials')
    .insert({
      partner: partner.key,
      code_id: code.id,
      code: code.code,
      first_name: input.first_name,
      last_name: input.last_name,
      email: input.email,
      phone: input.phone,
      email_norm: normaliseEmail(input.email),
      phone_norm: normalisePhone(input.phone),
      started_on: today,
      expires_on: expiresOn,
    })
    .select('id')
    .single()
  if (insertError) {
    if (insertError.code === '23505') return { ok: false, refusal: 'already_had_trial' }
    log.error('Trial row not written', { errorMessage: insertError.message })
    return { ok: false, failed: true }
  }

  // 4. The GHL contact and its tags.
  let contactId: string
  try {
    contactId = existing?.id ?? await createContact({
      firstName: input.first_name,
      lastName: input.last_name,
      email: input.email,
      phone: input.phone,
    })
    await addContactTagsStrict(contactId, [partner.trialTag, partner.sourceTag])
    // A contact we already had may be missing the phone she just gave us.
    if (existing && !existing.phone) void updateContact(contactId, { phone: input.phone })
  } catch (err) {
    log.error('GHL contact not set up; trial withdrawn so she can try again', { errorMessage: String(err) })
    await admin.from('partner_trials').delete().eq('id', row.id)
    return { ok: false, failed: true }
  }
  await admin.from('partner_trials').update({ ghl_contact_id: contactId }).eq('id', row.id)

  // 5. Welcome. Never fails the sign-up: she's in either way.
  const lastDay = lastTrialDay(expiresOn)
  void sendNotificationEmail([input.email], NotificationTemplates.partnerTrialWelcome(partner.name, input.first_name, lastDay))
    .catch(err => log.warn('Welcome email not sent', { errorMessage: String(err) }))

  log.info('Trial started', { ghlContactId: contactId })
  return { ok: true, lastDay }
}
