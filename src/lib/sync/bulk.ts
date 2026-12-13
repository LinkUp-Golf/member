// ============================================================
// Bulk GHL → Supabase reconcile, treating GHL as the source of truth:
//   1. Reconcile existing members GHL no longer tags — a member whose access
//      tag was removed (or whose contact was deleted) in GHL is deactivated,
//      so a cancellation propagates. First, because it's the part that must
//      not be lost when a run is cut short.
//   2. Import/update every GHL contact holding an access tag
//      (creating auth users for new contacts).
//
// Idempotent: safe to run repeatedly, and safe to be cut short — a truncated
// run just leaves the remaining contacts for the next one.
//
// Called by the daily cron (/api/cron/ghl-member-sync) and by the admin
// "Sync from GHL" button (/api/admin/sync), which is the same run on demand.
// ============================================================

import { randomUUID } from 'crypto'
import { createAdminClient } from '@/lib/supabase-server'
import { listContactsByTag } from '@/lib/ghl/client'
import { ALL_LOGIN_TAGS, hasAnyAccessTag } from '@/lib/ghl/tags'
import { logger } from '@/lib/logger'
import { FORMER_MEMBER_STATUS } from '@/lib/auth/former-member'
import { syncMember, refreshMembersFromGhl } from './index'
import { findUserIdByEmail } from './sign-in-email'

export interface BulkGhlSyncResult {
  total: number
  synced: number
  skipped: number
  deactivated: number
  errors: string[]
}

export async function runBulkGhlSync(
  opts: { requestId?: string } = {}
): Promise<BulkGhlSyncResult> {
  const requestId = opts.requestId ?? randomUUID()
  const log = logger.child({ requestId, action: 'bulk_ghl_sync' })
  const adminClient = createAdminClient()

  // ---- 1. Fetch all contacts with any access tag ------------
  // Fetch per-tag and deduplicate by contact ID (OR logic).
  const contactMap = new Map<string, (typeof contacts)[number]>()
  let contacts: Awaited<ReturnType<typeof listContactsByTag>> = []

  for (const tag of ALL_LOGIN_TAGS) {
    try {
      // GHL stores tags in lower case and its tag search matches case exactly:
      // asked for 'member-active-SD' it returned nobody (2026-12-03), so the
      // San Diego members were never imported from this list.
      const page = await listContactsByTag(tag.trim().toLowerCase())
      for (const c of page) contactMap.set(c.id, c)
    } catch (err) {
      log.warn('Failed to fetch contacts for tag', { metadata: { tag, error: String(err) } })
    }
  }

  contacts = Array.from(contactMap.values())
  log.info('GHL contacts fetched', { metadata: { total: contacts.length } })

  // ---- 2. Reconcile members GHL no longer tags --------------
  // Runs before the import below, which is the long part: a run cut short by
  // the function's time limit used to end inside the import, and someone whose
  // tag was removed (Brian Riehle, Bill King, 2026-12-03) stayed in the
  // directory however many nights it ran.
  // The fetch above only sees contacts that still hold an access tag.
  // A member whose tag was removed (cancelled) — or whose contact was deleted
  // — in GHL never appears there, so their status would stay 'active' forever.
  // Re-check exactly those members against GHL and deactivate the ones that
  // no longer qualify, so a cancellation in the source of truth propagates.
  let deactivated = 0
  const errors: string[] = []
  const seenContactIds = new Set(contacts.map(c => c.id))

  const { data: existingMembers } = await adminClient
    .from('members')
    .select('id, ghl_contact_id, membership_status')
    .neq('membership_status', 'suspended')

  // Only members we didn't already sync this run, and only those we can look
  // up in GHL (a member with no ghl_contact_id can't be reconciled here).
  const stale = (existingMembers ?? []).filter(
    m => m.ghl_contact_id && !seenContactIds.has(m.ghl_contact_id)
  )

  if (stale.length) {
    // Already-former members are re-checked too (a tag put back makes them
    // active again) but aren't counted as deactivated a second time.
    const newlyCheckedIds = stale
      .filter(m => m.membership_status !== FORMER_MEMBER_STATUS)
      .map(m => m.id)
    const { failed } = await refreshMembersFromGhl(
      stale.map(m => ({ id: m.id, ghl_contact_id: m.ghl_contact_id })),
      { supabase: adminClient, requestId }
    )

    // Count what actually got deactivated rather than inferring it: none of
    // these was suspended or former before this run, so any that is now was
    // made so by this reconcile — a removed tag makes a former member
    // (@/lib/auth/former-member), a deleted contact a suspended one.
    // refreshMembersFromGhl leaves still-tagged members active, so this
    // doesn't overcount a member a stale fetch happened to miss.
    if (newlyCheckedIds.length) {
      const { count } = await adminClient
        .from('members')
        .select('id', { count: 'exact', head: true })
        .in('id', newlyCheckedIds)
        .in('membership_status', ['suspended', FORMER_MEMBER_STATUS])
      deactivated = count ?? 0
    }

    if (failed) errors.push(`${failed} member(s) could not be reconciled — GHL lookup failed`)
  }

  // ---- 3. Sync each contact ---------------------------------
  let synced = 0
  let skipped = 0

  for (const contact of contacts) {
    try {
      if (!contact.email) {
        skipped++
        continue
      }

      // Don't provision an account for a contact GHL doesn't actually grant
      // access to — otherwise a contact returned without a usable access tag
      // would leave an orphaned auth user with no member row. syncMember would
      // skip it anyway; bail before creating the user.
      if (!hasAnyAccessTag(contact.tags ?? [])) {
        skipped++
        continue
      }

      // Check if a member row already exists: by contact first, so a member
      // whose email was changed in GHL is synced (which moves their sign-in,
      // ./sign-in-email) rather than given a second account; then by email,
      // for a contact GHL has given a new id.
      const { data: byContact, error: byContactError } = await adminClient
        .from('members')
        .select('id')
        .eq('ghl_contact_id', contact.id)
        .maybeSingle()
      if (byContactError) {
        errors.push(`${contact.email}: ${byContactError.message}`)
        continue
      }
      const { data: existing } = byContact
        ? { data: byContact }
        : await adminClient
            .from('members')
            .select('id')
            .eq('email', contact.email.toLowerCase())
            .maybeSingle()

      let userId: string

      if (existing) {
        userId = existing.id
      } else {
        // Create a Supabase auth user — email confirmed, no password.
        // They log in via magic link when they first access the app.
        const { data: created, error: createErr } = await adminClient.auth.admin.createUser({
          email: contact.email,
          email_confirm: true,
          user_metadata: {
            ghl_contact_id: contact.id,
            first_name: contact.firstName,
            last_name: contact.lastName,
          },
        })

        if (createErr && /already|registered|exists/i.test(createErr.message)) {
          // A login with no member row already has this address: one made by
          // signing in before the member row could be written (the empty
          // accounts of docs/decisions.md 2026-11-30). It holds nothing, so it
          // becomes theirs. Two contacts failed this way every run (2026-12-12).
          const holderId = await findUserIdByEmail(adminClient, contact.email.toLowerCase())
          if (!holderId) {
            errors.push(`${contact.email}: ${createErr.message}, and that login could not be found`)
            continue
          }
          const { data: holderRow } = await adminClient.from('members').select('id').eq('id', holderId).maybeSingle()
          if (holderRow) {
            errors.push(`${contact.email}: the login with this address belongs to another member`)
            continue
          }
          userId = holderId
        } else if (createErr || !created.user) {
          errors.push(`${contact.email}: ${createErr?.message ?? 'unknown error'}`)
          continue
        } else {
          userId = created.user.id
        }
      }

      const result = await syncMember({
        contact,
        userId,
        ctx: { supabase: adminClient, requestId },
      })

      // Synced, but with something left undone (an email that couldn't move):
      // listed with the errors so the admin who pressed Sync sees it.
      if (result.warning) errors.push(`${contact.email}: ${result.warning}`)

      if (result.success && result.action !== 'skipped') {
        synced++
      } else if (result.action === 'skipped') {
        skipped++
      } else {
        errors.push(`${contact.email}: sync failed — ${result.error ?? 'unknown'}`)
      }
    } catch (err) {
      errors.push(`${contact.email}: ${String(err)}`)
    }
  }

  log.info('Bulk sync complete', {
    metadata: { total: contacts.length, synced, skipped, deactivated, errors: errors.length },
  })

  return { total: contacts.length, synced, skipped, deactivated, errors }
}
