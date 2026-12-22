// ============================================================
// Sync orchestrator — single entry point for all GHL → Supabase
// sync operations. Composes member + membership sync.
//
// Used by:
//   - auth/callback (on login)
//   - webhooks/ghl (on GHL event)
//   - supabase/functions/ghl-bulk-sync (initial seed)
// ============================================================

import { logger } from '@/lib/logger'
import { COURSE_TAG_MAP, communityMemberSlugs, courseSlugForTag, courseTagsHeld, hasCourseAccessTag, hasHostTag, hasPartnerTag } from '@/lib/ghl/tags'
import { getContactByIdStrict } from '@/lib/ghl/client'
import { repairContactId } from './contact-repair'
import { upsertMember, deactivateMember, stampMembershipLifecycle } from './member.sync'
import { syncCourseMemberships } from './membership.sync'
import { ensurePartnerRow, syncHostStatus } from './roles.sync'
import { syncProfileFromGhl } from './profile.sync'
import { syncHostClubFromGhl } from './host-club.sync'
import type { GHLContact } from '@/types'
import type { SyncContext, SyncResult } from './types'

export type { SyncResult, BulkSyncResult, SyncContext } from './types'
// The bulk reconcile lives in './bulk' and is imported from there directly —
// re-exporting it here would make index ↔ bulk a cycle.

// ---- Single member sync ------------------------------------

export async function syncMember(params: {
  contact: GHLContact
  userId: string
  ctx: SyncContext
}): Promise<SyncResult> {
  const { contact, userId, ctx } = params
  const log = logger.child({ requestId: ctx.requestId, userId, action: 'sync_member' })
  const tags = contact.tags ?? []

  // A golf member carries a course tag. A member left with no access or role
  // tag at all becomes a former member (@/lib/auth/former-member, decided in
  // upsertMember). A host-<community> tag counts as membership of that
  // community (communityMemberSlugs). Anyone else — a referral partner or an
  // old-'host'-only user, or a contact who was never a member — becomes a course-less
  // non-member. They can still sign in; isGuestOnly decides what they reach.
  const isMember = hasCourseAccessTag(tags)
  let homeCourseId: string | null = null

  // First course tag in map order wins the home course. Matched case-
  // insensitively and returned canonically, so COURSE_TAG_MAP[homeTag] is
  // always a hit however GHL spelled the tag on the contact.
  const homeTag = courseTagsHeld(tags)[0]

  if (isMember && homeTag) {
    const courseSlug = COURSE_TAG_MAP[homeTag]
    const { data: homeCourse } = await ctx.supabase
      .from('courses')
      .select('id')
      .eq('slug', courseSlug)
      .single()

    if (!homeCourse) {
      log.warn('Home course not found', { metadata: { courseSlug } })
      return { success: false, userId, action: 'skipped', error: `Course not found: ${courseSlug}` }
    }
    homeCourseId = homeCourse.id
  } else if (isMember) {
    // A community membership tag (member-active-oc) or a host's community tag
    // (host-san diego): the home course is the one the community's own
    // membership tag gives its members (Aviara for San Diego), else the
    // community's first active venue, or none while it has no venue yet.
    const slug = communityMemberSlugs(tags)[0]
    const { data: community } = await ctx.supabase
      .from('communities').select('id, membership_tag').eq('slug', slug).maybeSingle()
    const tagCourseSlug = community?.membership_tag ? courseSlugForTag(community.membership_tag as string) : null
    const { data: tagCourse } = tagCourseSlug
      ? await ctx.supabase.from('courses').select('id').eq('slug', tagCourseSlug).maybeSingle()
      : { data: null }
    if (tagCourse) {
      homeCourseId = tagCourse.id
    } else if (community) {
      const { data: venue } = await ctx.supabase
        .from('courses')
        .select('id')
        .eq('community_id', community.id)
        .eq('active', true)
        .eq('approval_status', 'active')
        .order('name')
        .limit(1)
        .maybeSingle()
      homeCourseId = venue?.id ?? null
    } else {
      log.warn('Community not found for membership tag', { metadata: { slug } })
    }
  }

  // Upsert member row (course-less for a non-member)
  const memberResult = await upsertMember({ contact, userId, homeCourseId, isMember, ctx })
  if (!memberResult.success) return memberResult

  // business_name / role_title / linkedin_url from GHL custom fields. GHL wins
  // where it has a value, so a correction there reaches the app.
  await syncProfileFromGhl({ userId, contact, ctx })

  // Course memberships only apply to golf members.
  if (isMember && homeCourseId) {
    await syncCourseMemberships({ userId, tags, homeCourseId, ctx })
  }

  // Provision the workspace row each role tag implies (idempotent).
  // The host tag is the host engagement (Greg, 2026-12-05): with it the host
  // row is active, without it suspended. Only Greg adds or removes it in GHL.
  await syncHostStatus(userId, contact, hasHostTag(tags), ctx)
  if (hasHostTag(tags)) await syncHostClubFromGhl({ userId, contact, ctx })
  if (hasPartnerTag(tags)) await ensurePartnerRow(userId, contact, ctx)

  log.info('Member sync complete', { ghlContactId: contact.id, metadata: { isMember } })
  return { success: true, userId, action: 'updated', ...(memberResult.warning ? { warning: memberResult.warning } : {}) }
}

// ---- Webhook-triggered sync (contact ID known, no userId yet) --
// Used when GHL fires a webhook for a contact that may or may not
// have a Supabase account yet.

export async function syncMemberByContactId(params: {
  contact: GHLContact
  ctx: SyncContext
}): Promise<SyncResult> {
  const { contact, ctx } = params

  // Look up the Supabase user by GHL contact ID
  const { data: member } = await ctx.supabase
    .from('members')
    .select('id')
    .eq('ghl_contact_id', contact.id)
    .single()

  if (!member) {
    // Contact doesn't have a Supabase account yet — they haven't logged in.
    // Nothing to sync until they authenticate for the first time.
    logger.debug('No Supabase member for GHL contact — skipping', {
      metadata: { ghlContactId: contact.id },
    })
    return { success: true, action: 'skipped' }
  }

  return syncMember({ contact, userId: member.id, ctx })
}

// ---- Refresh a known set of members from GHL ----------------
// Re-pulls each member's current GHL tags so membership state is up to date.
// Uses getContactByIdStrict so a genuine 404 (contact deleted in GHL) is told
// apart from a transient outage:
//   - contact present              → full sync (active member, or non_member
//                                    with no home course when the tag's gone)
//   - contact not found            → look them up by email first
//                                    (repairContactId: merged or re-added
//                                    contacts get a new id); only if GHL has
//                                    no contact for the email either,
//                                    deactivate + clear tags (can't sign in)
//   - outage / network (throws)    → leave tags as-is, count as failed
// The failed/refreshed split lets the payment flow fail closed on a total
// outage instead of paying on stale membership tags.

export async function refreshMembersFromGhl(
  members: Array<{ id: string; ghl_contact_id: string | null }>,
  ctx: SyncContext
): Promise<{ refreshed: number; failed: number }> {
  let refreshed = 0
  let failed = 0

  async function storeTags(memberId: string, tags: string[]) {
    await deactivateMember(memberId, ctx)
    await ctx.supabase
      .from('members')
      .update({ ghl_tags: tags, updated_at: new Date().toISOString() })
      .eq('id', memberId)
    // Lost their membership tag — stamp the cancellation so commission accrual stops.
    await stampMembershipLifecycle(ctx.supabase, memberId, tags)
  }

  for (const m of members) {
    if (!m.ghl_contact_id) { failed++; continue }
    try {
      const contact = (await getContactByIdStrict(m.ghl_contact_id))
        ?? (await repairContactId(ctx.supabase, m.id, m.ghl_contact_id))

      if (!contact) {
        // Genuinely deleted in GHL — no longer a member; clear the stale tags
        // so they stop counting as converted.
        await storeTags(m.id, [])
        refreshed++
        continue
      }

      // Losing every access tag makes them a former member (or, for someone
      // who was never a member, a non-member guest), not a suspended account.
      // 'suspended' is left to mean what an admin means by it.
      const result = await syncMember({ contact, userId: m.id, ctx })
      if (!result.success) { failed++; continue }
      refreshed++
    } catch {
      // Outage / transient — do NOT touch the stored tags; this counts as a
      // failure so a whole-outage payout is refused rather than run stale.
      failed++
    }
  }

  return { refreshed, failed }
}
