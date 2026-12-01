// Server helpers for managing events: which venues a member may post at, who
// may host there, and how many slots a venue-day already holds. Server-only;
// the permission rules are src/lib/communities/permissions.ts.

import type { createAdminClient } from '@/lib/supabase-server'
import { venuesForEvents, type Actor } from '@/lib/communities/permissions'
import { DEFAULT_MAX_PLAYERS_PER_DAY } from '@/lib/constants'
import { nameOrEmail } from '@/lib/utils'
import { FOURSOME } from './rules'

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
 * Who may host at each venue: its approved hosts and its community's Captain.
 * An event can also have no host (a public course).
 */
export async function hostOptionsByVenue(
  admin: AdminClient,
  venues: readonly ManageVenue[],
): Promise<Record<string, PersonOption[]>> {
  const ids = venues.map(v => v.id)
  const communityIds = [...new Set(venues.map(v => v.community_id).filter((c): c is string => !!c))]
  if (ids.length === 0) return {}

  const [{ data: hosted }, { data: communities }] = await Promise.all([
    admin.from('host_venues').select('course_id, hosts!inner(member_id, status)').in('course_id', ids).eq('status', 'approved').eq('hosts.status', 'active'),
    communityIds.length
      ? admin.from('communities').select('id, captain_member_id').in('id', communityIds)
      : Promise.resolve({ data: [] as { id: string; captain_member_id: string | null }[] }),
  ])

  const byVenue: Record<string, Set<string>> = Object.fromEntries(ids.map(id => [id, new Set<string>()]))
  for (const row of (hosted ?? []) as unknown as { course_id: string; hosts: { member_id: string } | { member_id: string }[] }[]) {
    const hosts = Array.isArray(row.hosts) ? row.hosts : [row.hosts]
    hosts.forEach(h => byVenue[row.course_id]?.add(h.member_id))
  }
  const captainOf = new Map((communities ?? []).map(c => [c.id, c.captain_member_id]))
  for (const v of venues) {
    const captain = v.community_id ? captainOf.get(v.community_id) : null
    if (captain) byVenue[v.id]?.add(captain)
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

/** Who hosts at each Captain venue unless it's changed by hand: its Captain. */
export async function captainHosts(admin: AdminClient): Promise<Map<string, string>> {
  const { data } = await admin
    .from('communities')
    .select('captain_member_id, captain_venue_id')
    .not('captain_venue_id', 'is', null)
    .not('captain_member_id', 'is', null)
  return new Map((data ?? []).map(c => [c.captain_venue_id as string, c.captain_member_id as string]))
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
      .select('member_id, avatar_url')
      .in('member_id', ids.slice(i, i + 100))
      .not('avatar_url', 'is', null)
    for (const p of data ?? []) if (p.avatar_url) out.set(p.member_id as string, p.avatar_url as string)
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
