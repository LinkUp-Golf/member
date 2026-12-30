// A failed payment can take the membership tag off in GHL, and with it the
// member's way into the app. Once the missed payment clears, this puts the tag
// back (Greg, 2026-12-29). GHL's own workflow only adds the old
// 'avi member - active', which opens the app but not the directory, so holding
// that one doesn't count as being restored. Server-only. Called from ./card.

import { createAdminClient } from '@/lib/supabase-server'
import { addContactTagsStrict, getContactByIdStrict } from '@/lib/ghl/client'
import { becomesFormerMember } from '@/lib/auth/former-member'
import { withoutOldMembershipTags } from '@/lib/ghl/tags'
import { invalidateMembershipCache } from '@/lib/auth/ghl-validator'
import { getCache } from '@/lib/cache'
import { MEMBER_ROW_NS, memberRowKey } from '@/lib/cache/keys'
import { syncMember } from '@/lib/sync'
import { logger } from '@/lib/logger'
import type { SubscriptionFact } from '@/lib/revenue/rules'

export interface BillingMember {
  id: string
  email: string | null
  ghl_contact_id: string | null
  membership_status: string | null
  membership_start_date: string | null
  home_course_id: string | null
}

/** Whose subscription it is: by GHL contact, then by the email they paid with. */
export async function findBillingMember(fact: Pick<SubscriptionFact, 'contactId' | 'email'>): Promise<BillingMember | null> {
  const admin = createAdminClient()
  const find = async (column: 'ghl_contact_id' | 'email', value: string | null) => {
    if (!value) return null
    const { data, error } = await admin
      .from('members')
      .select('id, email, ghl_contact_id, membership_status, membership_start_date, home_course_id')
      .eq(column, value).limit(1).maybeSingle()
    if (error) throw new Error(error.message)
    return data as BillingMember | null
  }
  return (await find('ghl_contact_id', fact.contactId)) ?? (await find('email', fact.email?.trim().toLowerCase() ?? null))
}

/**
 * Puts the community's membership tag back on a member who has just paid what
 * they missed. Only on a former member: never someone an admin suspended, a
 * contact who was never a member, or one who still holds any other access. Throws if
 * GHL can't be reached, so the webhook is delivered again.
 */
export async function restoreMembership(fact: Pick<SubscriptionFact, 'id' | 'contactId' | 'email'>): Promise<boolean> {
  const member = await findBillingMember(fact)
  if (!member?.ghl_contact_id || member.membership_status === 'suspended') return false
  const contact = await getContactByIdStrict(member.ghl_contact_id)
  if (!contact || !becomesFormerMember(withoutOldMembershipTags(contact.tags ?? []), member)) return false

  const admin = createAdminClient()
  const { data, error } = member.home_course_id
    ? await admin.from('courses').select('community:communities!courses_community_id_fkey(membership_tag)').eq('id', member.home_course_id).maybeSingle()
    : { data: null, error: null }
  if (error) throw new Error(error.message)
  const community = data?.community as { membership_tag: string | null } | { membership_tag: string | null }[] | null | undefined
  const tag = (Array.isArray(community) ? community[0] : community)?.membership_tag
  if (!tag) {
    logger.error('Paid up, but no membership tag to put back', { action: 'billing.restore_no_tag', userId: member.id })
    return false
  }

  await addContactTagsStrict(contact.id, [tag])
  // Sign-in reads GHL live, so what follows only saves waiting for the next sync.
  try {
    await syncMember({ contact: { ...contact, tags: [...(contact.tags ?? []), tag] }, userId: member.id, ctx: { supabase: admin, requestId: `billing-${fact.id}` } })
    await invalidateMembershipCache(member.id)
    await getCache(MEMBER_ROW_NS).delete(memberRowKey(member.id))
  } catch (err) {
    logger.warn('Member not synced after paying up', { action: 'billing.restore_sync', userId: member.id, errorMessage: String(err) })
  }
  logger.info('Membership restored after a missed payment', { action: 'billing.restored', userId: member.id, metadata: { subscriptionId: fact.id, tag } })
  return true
}
