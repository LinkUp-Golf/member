// Reads and writes host restrictions (20261206000002) and the industries and
// jobs a host excludes (20261219000001). Server-only (service role). The rules
// are ./restrictions and ./exclusions (pure).

import type { createAdminClient } from '@/lib/supabase-server'
import { logger } from '@/lib/logger'
import type { ViewerRestrictions } from './restrictions'
import { exclusionReason, hostsExcluding, isKeptOut, NO_EXCLUSIONS, type ExclusionSubject, type HostChoice, type HostExclusions } from './exclusions'

type AdminClient = ReturnType<typeof createAdminClient>
type PairTable = 'host_member_restrictions' | 'host_exclusion_exceptions'

/**
 * What decides which events a member sees. Fails open: an unreadable table
 * shows the member every event rather than an empty calendar, and is logged.
 */
export async function loadViewerRestrictions(admin: AdminClient, memberId: string, isAdmin: boolean): Promise<ViewerRestrictions> {
  if (isAdmin) return { isAdmin, restrictedBy: new Set(), onEventIds: new Set() }
  const [restricted, mine, excluding] = await Promise.all([
    admin.from('host_member_restrictions').select('host_member_id').eq('member_id', memberId),
    admin.from('event_registrations').select('event_id').eq('member_id', memberId).neq('status', 'cancelled'),
    loadHostsExcluding(admin, memberId),
  ])
  if (restricted.error || mine.error) {
    logger.error('host restrictions: could not be read; showing every event', {
      action: 'hosts.restrictions.load',
      metadata: { member_id: memberId },
      errorMessage: restricted.error?.message ?? mine.error?.message,
    })
  }
  return {
    isAdmin,
    // Restricted by name, or by an industry or job the host excludes.
    restrictedBy: new Set([
      ...(restricted.error ? [] : (restricted.data ?? []).map(r => r.host_member_id as string)),
      ...excluding,
    ]),
    onEventIds: new Set(mine.error ? [] : (mine.data ?? []).map(r => r.event_id as string)),
  }
}

/** Hosts whose excluded industries or jobs this member matches. Fails open, like the rest. */
async function loadHostsExcluding(admin: AdminClient, memberId: string): Promise<string[]> {
  try {
    const [rules, exceptions, subject] = await Promise.all([
      allExclusions(admin),
      admin.from('host_exclusion_exceptions').select('host_member_id').eq('member_id', memberId),
      exclusionSubject(admin, memberId),
    ])
    if (exceptions.error) throw new Error(exceptions.error.message)
    return hostsExcluding(
      memberId,
      subject,
      [...rules].map(([host_member_id, r]) => ({ host_member_id, ...r })),
      new Set((exceptions.data ?? []).map(r => r.host_member_id as string)),
    )
  } catch (err) {
    logger.error('host exclusions: could not be read; not applied', {
      action: 'hosts.exclusions.load',
      metadata: { member_id: memberId },
      errorMessage: err instanceof Error ? err.message : String(err),
    })
    return []
  }
}

/** What a host's exclusions are matched against. Throws on a failed read. */
async function exclusionSubject(admin: AdminClient, memberId: string): Promise<ExclusionSubject> {
  const { data, error } = await admin.from('member_profiles').select('role_title, business_name, industry_category').eq('id', memberId).maybeSingle()
  if (error) throw new Error(error.message)
  return {
    title: (data?.role_title as string | null) ?? '',
    company: (data?.business_name as string | null) ?? '',
    industry: (data?.industry_category as string | null) ?? '',
  }
}

/** Every host's exclusions, by host. Throws on a failed read. */
export async function allExclusions(admin: AdminClient): Promise<Map<string, HostExclusions>> {
  const { data, error } = await admin.from('host_exclusions').select('host_member_id, industries, words')
  if (error) throw new Error(error.message)
  return new Map((data ?? []).map(r => [r.host_member_id as string, { industries: r.industries as string[], words: r.words as string[] }]))
}

/** The industries and jobs a host excludes. Throws on a failed read. */
export async function exclusionsOfHost(admin: AdminClient, hostMemberId: string): Promise<HostExclusions> {
  const { data, error } = await admin.from('host_exclusions').select('industries, words').eq('host_member_id', hostMemberId).maybeSingle()
  if (error) throw new Error(error.message)
  return data ? { industries: data.industries as string[], words: data.words as string[] } : NO_EXCLUSIONS
}

/** Replaces the industries and jobs a host excludes. */
export async function saveExclusions(admin: AdminClient, hostMemberId: string, value: HostExclusions): Promise<void> {
  const { error } = await admin
    .from('host_exclusions')
    .upsert({ host_member_id: hostMemberId, ...value, updated_at: new Date().toISOString() }, { onConflict: 'host_member_id' })
  if (error) throw new Error(error.message)
}

async function membersIn(admin: AdminClient, table: PairTable, hostMemberId: string): Promise<Set<string>> {
  const { data, error } = await admin.from(table).select('member_id').eq('host_member_id', hostMemberId)
  if (error) throw new Error(error.message)
  return new Set((data ?? []).map(r => r.member_id as string))
}

/** The members a host has restricted. Throws on a failed read. */
export const restrictedByHost = (admin: AdminClient, hostMemberId: string) => membersIn(admin, 'host_member_restrictions', hostMemberId)

/** Members a host lets in although their exclusions match. Throws on a failed read. */
export const allowedByHost = (admin: AdminClient, hostMemberId: string) => membersIn(admin, 'host_exclusion_exceptions', hostMemberId)

/**
 * Of these members, the ones a host keeps out of their events, by name or by
 * an exclusion they match. Throws on a failed read: this decides who is told
 * about an event, and telling someone kept out can't be taken back.
 */
export async function keptOutByHost(admin: AdminClient, hostMemberId: string, memberIds: readonly string[]): Promise<Set<string>> {
  const [restricted, allowed, exclusions] = await Promise.all([
    restrictedByHost(admin, hostMemberId),
    allowedByHost(admin, hostMemberId),
    exclusionsOfHost(admin, hostMemberId),
  ])
  const out = new Set(memberIds.filter(id => restricted.has(id)))
  if (exclusions.industries.length === 0 && exclusions.words.length === 0) return out
  for (let i = 0; i < memberIds.length; i += 100) {
    const { data, error } = await admin
      .from('member_profiles')
      .select('id, role_title, business_name, industry_category')
      .in('id', memberIds.slice(i, i + 100))
    if (error) throw new Error(error.message)
    for (const p of data ?? []) {
      const id = p.id as string
      const reason = exclusionReason(exclusions, {
        title: (p.role_title as string | null) ?? '',
        company: (p.business_name as string | null) ?? '',
        industry: (p.industry_category as string | null) ?? '',
      })
      if (isKeptOut(restricted.has(id) ? 'restricted' : allowed.has(id) ? 'allowed' : null, reason)) out.add(id)
    }
  }
  return out
}

/** Forgets a host's own choice about a member, so only their exclusions decide. */
export async function clearChoice(admin: AdminClient, hostMemberId: string, memberId: string): Promise<void> {
  for (const table of ['host_exclusion_exceptions', 'host_member_restrictions'] as const) {
    const { error } = await admin.from(table).delete().eq('host_member_id', hostMemberId).eq('member_id', memberId)
    if (error) throw new Error(error.message)
  }
}

/**
 * Restricts a member from a host's events, or lets them in, and returns the
 * choice now on record. Letting in someone the host's exclusions match records
 * an exception; anyone else just loses the restriction, so an exclusion added
 * later still covers them.
 */
export async function setRestricted(admin: AdminClient, hostMemberId: string, memberId: string, restricted: boolean): Promise<HostChoice> {
  const add = async (table: PairTable) => {
    const { error } = await admin.from(table).upsert({ host_member_id: hostMemberId, member_id: memberId }, { onConflict: 'host_member_id,member_id', ignoreDuplicates: true })
    if (error) throw new Error(error.message)
  }
  const remove = async (table: PairTable) => {
    const { error } = await admin.from(table).delete().eq('host_member_id', hostMemberId).eq('member_id', memberId)
    if (error) throw new Error(error.message)
  }

  // Added before the other is removed: if the second step fails, the restriction wins.
  if (restricted) {
    await add('host_member_restrictions')
    await remove('host_exclusion_exceptions')
    return 'restricted'
  }
  const [exclusions, subject] = await Promise.all([exclusionsOfHost(admin, hostMemberId), exclusionSubject(admin, memberId)])
  const matches = exclusionReason(exclusions, subject) !== null
  if (matches) await add('host_exclusion_exceptions')
  await remove('host_member_restrictions')
  return matches ? 'allowed' : null
}
