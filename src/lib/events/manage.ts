// Server helpers for managing events: which venues a member may post at, who
// may host there, and how many slots a venue-day already holds. Server-only;
// the permission rules are src/lib/communities/permissions.ts.

import type { createAdminClient } from '@/lib/supabase-server'
import { venuesForEvents, type Actor } from '@/lib/communities/permissions'
import { DEFAULT_MAX_PLAYERS_PER_DAY } from '@/lib/constants'
import { nameOrEmail } from '@/lib/utils'
import { FOURSOME } from './rules'
import { loadHostCommunities, venueInHostCommunities } from '@/lib/hosts/community'

type AdminClient = ReturnType<typeof createAdminClient>

export interface ManageVenue {
  id: string
  name: string
  community_id: string | null
  timezone: string | null
  max_players_per_day: number
}

export interface PersonOption {
  id: string
  name: string
}

/** The venues this member may post events at. */
export async function manageableVenues(admin: AdminClient, actor: Actor): Promise<ManageVenue[]> {
  const { data } = await admin
    .from('courses')
    .select('id, name, community_id, timezone, max_players_per_day')
    .eq('approval_status', 'active')
    .order('name')
  const venues = (data ?? []).map(v => ({
    ...v,
    max_players_per_day: v.max_players_per_day ?? DEFAULT_MAX_PLAYERS_PER_DAY,
  })) as ManageVenue[]
  return venuesForEvents(actor, venues)
}

/**
 * Who may host at each venue: its approved hosts, and its lead host
 * (`courses.lead_host_member_id`). An event can also have no host (a public
 * course).
 */
export async function hostOptionsByVenue(
  admin: AdminClient,
  venues: readonly ManageVenue[],
): Promise<Record<string, PersonOption[]>> {
  const ids = venues.map(v => v.id)
  if (ids.length === 0) return {}

  const [{ data: hosted }, leads] = await Promise.all([
    admin.from('host_venues').select('course_id, hosts!inner(member_id, status)').in('course_id', ids).eq('status', 'approved').eq('hosts.status', 'active'),
    leadHosts(admin),
  ])

  const byVenue: Record<string, Set<string>> = Object.fromEntries(ids.map(id => [id, new Set<string>()]))
  for (const row of (hosted ?? []) as unknown as { course_id: string; hosts: { member_id: string } | { member_id: string }[] }[]) {
    const hosts = Array.isArray(row.hosts) ? row.hosts : [row.hosts]
    hosts.forEach(h => byVenue[row.course_id]?.add(h.member_id))
  }
  for (const v of venues) {
    const lead = leads.get(v.id)
    if (lead) byVenue[v.id]?.add(lead)
  }

  // A host is offered only at venues in a community their host tag names.
  const tagged = [...new Set(Object.values(byVenue).flatMap(s => [...s]))]
  const communities = await loadHostCommunities(admin, tagged)
  for (const v of venues) {
    const set = byVenue[v.id]
    if (!set) continue
    for (const id of [...set]) {
      if (!venueInHostCommunities(v.community_id ?? null, communities.get(id) ?? null)) set.delete(id)
    }
  }

  const memberIds = [...new Set(Object.values(byVenue).flatMap(s => [...s]))]
  const names = await memberNames(admin, memberIds)
  return Object.fromEntries(
    Object.entries(byVenue).map(([venueId, set]) => [
      venueId,
      [...set].map(id => ({ id, name: names.get(id) ?? 'Member' })).sort((a, b) => a.name.localeCompare(b.name)),
    ]),
  )
}

/**
 * Each venue's lead host (`courses.lead_host_member_id`, 20261206000001): who
 * hosts its events unless changed by hand, and the name in slot 1 of a synced
 * club tee sheet. Greg at Aviara. Replaced the Captain (the git tag captain-model).
 */
export async function leadHosts(admin: AdminClient): Promise<Map<string, string>> {
  const { data } = await admin.from('courses').select('id, lead_host_member_id').not('lead_host_member_id', 'is', null)
  return new Map((data ?? []).map(c => [c.id as string, c.lead_host_member_id as string]))
}

/**
 * Whether LinkUp keeps this club's tee sheet (`courses.tee_sheet_synced`):
 * Aviara. There, admins make the club's entries whoever hosts. Throws on a
 * failed read, so the caller decides.
 */
export async function isSyncedVenue(admin: AdminClient, courseId: string): Promise<boolean> {
  const { data, error } = await admin.from('courses').select('tee_sheet_synced').eq('id', courseId).maybeSingle()
  if (error) throw new Error(error.message)
  return data?.tee_sheet_synced === true
}

export async function memberNames(admin: AdminClient, ids: readonly string[]): Promise<Map<string, string>> {
  if (ids.length === 0) return new Map()
  const { data } = await admin.from('members').select('id, first_name, last_name, email').in('id', [...ids])
  return new Map(
    (data ?? []).map(m => [m.id as string, nameOrEmail(`${m.first_name ?? ''} ${m.last_name ?? ''}`, m.email) || 'Member']),
  )
}

/** Profile photos, for those who have one. An unreadable table is no photos, not an error. */
export async function memberPhotos(admin: AdminClient, ids: readonly string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>()
  for (let i = 0; i < ids.length; i += 100) {
    const { data } = await admin
      .from('member_profiles')
      .select('id, avatar_url')
      .in('id', ids.slice(i, i + 100))
      .not('avatar_url', 'is', null)
    for (const p of data ?? []) if (p.avatar_url) out.set(p.id as string, p.avatar_url as string)
  }
  return out
}

/** Slots already posted at a venue on each date (scheduled events only). */
export async function postedSlotsByDate(
  admin: AdminClient,
  courseId: string,
  dates: readonly string[],
  excludeEventId?: string,
): Promise<Map<string, number>> {
  const out = new Map<string, number>()
  if (dates.length === 0) return out
  let q = admin
    .from('events')
    .select('id, event_date, foursomes')
    .eq('course_id', courseId)
    .eq('status', 'scheduled')
    .gte('event_date', [...dates].sort()[0]!)
    .lte('event_date', [...dates].sort().at(-1)!)
  if (excludeEventId) q = q.neq('id', excludeEventId)
  const { data } = await q
  for (const e of data ?? []) out.set(e.event_date, (out.get(e.event_date) ?? 0) + e.foursomes * FOURSOME)
  return out
}
