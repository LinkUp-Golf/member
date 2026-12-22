// Reads and writes Your Host Profile and the hosts members see (Greg,
// 2026-12-22). Server-only (service role). Rules: ./profile.

import type { createAdminClient } from '@/lib/supabase-server'
import { logger } from '@/lib/logger'
import { getCache } from '@/lib/cache'
import { COURSE_MEMBERS_NS, MEMBER_DETAIL_NS, courseMembersPrefix, memberDetailKey } from '@/lib/cache/keys'
import { syncedChanges } from '@/lib/ghl/profile-fields'
import { pushProfileToGhl } from '@/lib/sync/profile.push'
import { titleCaseName } from '@/lib/utils'
import { loadHostCommunities, venueInHostCommunities } from './community'
import {
  HOST_CLUB_FIELDS, hostClub, linkedinAddress, webAddress,
  type HostIntroduction, type HostProfileForm, type HostVenue,
} from './profile'

type AdminClient = ReturnType<typeof createAdminClient>
type ClubRow = { member_id: string; club_name: string | null; club_website: string | null; club_town: string | null; club_in_ghl: boolean; message: string | null }

const CLUB_COLUMNS = 'member_id, club_name, club_website, club_town, club_in_ghl, message'

/** Each host's approved venues, kept to the communities their tag names (as loadActor does). */
async function venuesOfHosts(admin: AdminClient, memberIds: readonly string[]): Promise<Map<string, HostVenue[]>> {
  const out = new Map<string, HostVenue[]>()
  if (memberIds.length === 0) return out
  const [{ data, error }, communities] = await Promise.all([
    admin
      .from('host_venues')
      .select('hosts!inner(member_id, status), courses!inner(id, name, city, community_id, lead_host_member_id)')
      .in('hosts.member_id', [...memberIds])
      .eq('hosts.status', 'active')
      .eq('status', 'approved'),
    loadHostCommunities(admin, memberIds),
  ])
  if (error) throw new Error(error.message)
  type Row = { hosts: { member_id: string }; courses: HostVenue & { community_id: string | null } }
  for (const { hosts, courses } of (data ?? []) as unknown as Row[]) {
    if (!venueInHostCommunities(courses.community_id, communities.get(hosts.member_id) ?? null)) continue
    out.set(hosts.member_id, [...(out.get(hosts.member_id) ?? []), courses])
  }
  return out
}

interface LoadedHostProfile {
  form: HostProfileForm
  avatar_url: string | null
  home_course_id: string | null
  /** The names exactly as stored: the form shows them title-cased. */
  names: { first_name: string; last_name: string }
  row: ClubRow | null
}

/** A host's own profile. Throws on a failed read. */
export async function loadHostProfile(admin: AdminClient, memberId: string): Promise<LoadedHostProfile> {
  const [member, profile, row, venues] = await Promise.all([
    admin.from('members').select('first_name, last_name, home_course_id').eq('id', memberId).single(),
    admin.from('member_profiles').select('role_title, business_name, linkedin_url, avatar_url').eq('id', memberId).maybeSingle(),
    admin.from('host_profiles').select(CLUB_COLUMNS).eq('member_id', memberId).maybeSingle(),
    venuesOfHosts(admin, [memberId]),
  ])
  const failed = member.error ?? profile.error ?? row.error
  if (failed || !member.data) throw new Error(failed?.message ?? 'No such member')
  const names = {
    first_name: ((member.data.first_name as string | null) ?? '').trim(),
    last_name: ((member.data.last_name as string | null) ?? '').trim(),
  }
  const saved = row.data as ClubRow | null
  return {
    form: {
      first_name: titleCaseName(names.first_name),
      last_name: titleCaseName(names.last_name),
      role_title: (profile.data?.role_title as string | null)?.trim() ?? '',
      business_name: (profile.data?.business_name as string | null)?.trim() ?? '',
      linkedin_url: (profile.data?.linkedin_url as string | null)?.trim() ?? '',
      ...hostClub(saved, venues.get(memberId) ?? [], memberId),
      message: saved?.message ?? '',
    },
    avatar_url: (profile.data?.avatar_url as string | null) ?? null,
    home_course_id: (member.data.home_course_id as string | null) ?? null,
    names,
    row: saved,
  }
}

/**
 * Saves a host's profile, GHL first: it holds these fields too, and the next
 * GHL → app sync would put the old values back over a change that never got
 * there. Throws GhlProfileSyncError before anything is saved in the app.
 */
export async function saveHostProfile(
  admin: AdminClient,
  host: { id: string; memberId: string; ghlContactId: string | null | undefined },
  before: LoadedHostProfile,
  next: HostProfileForm,
): Promise<void> {
  const { memberId, ghlContactId } = host
  // A name only shown title-cased hasn't been edited.
  const nameChanges: { first_name?: string; last_name?: string } = {}
  if (next.first_name !== before.form.first_name) nameChanges.first_name = next.first_name
  if (next.last_name !== before.form.last_name) nameChanges.last_name = next.last_name
  const profileChanges = syncedChanges(before.form, {
    role_title: next.role_title, business_name: next.business_name, linkedin_url: next.linkedin_url,
  })
  const clubChanged = HOST_CLUB_FIELDS.some(f => next[f] !== (before.row?.[f] ?? ''))

  let clubInGhl = !clubChanged && (before.row?.club_in_ghl ?? false)
  if (ghlContactId) {
    const club = clubInGhl ? undefined : { club_name: next.club_name, club_website: next.club_website, club_town: next.club_town }
    const written = await pushProfileToGhl(ghlContactId, { ...profileChanges, ...nameChanges }, club)
    clubInGhl = clubInGhl || written
  } else {
    logger.warn('Host profile saved for a host with no GHL contact — not synced', { action: 'host_profile.save', userId: memberId })
  }

  const now = new Date().toISOString()
  const must = ({ error }: { error: { message: string } | null }) => { if (error) throw new Error(error.message) }
  if (Object.keys(nameChanges).length) {
    must(await admin.from('members').update({ ...nameChanges, updated_at: now }).eq('id', memberId))
    must(await admin.from('hosts').update({ name: `${next.first_name} ${next.last_name}`, updated_at: now }).eq('id', host.id))
  }
  if (Object.keys(profileChanges).length) {
    must(await admin.from('member_profiles').update({ ...profileChanges, updated_at: now }).eq('id', memberId))
  }
  must(await admin.from('host_profiles').upsert({
    member_id: memberId,
    club_name: next.club_name || null,
    club_website: next.club_website || null,
    club_town: next.club_town || null,
    club_in_ghl: clubInGhl,
    message: next.message || null,
    updated_at: now,
  }, { onConflict: 'member_id' }))

  await getCache(MEMBER_DETAIL_NS).delete(memberDetailKey(memberId)).catch(() => {})
  if (before.home_course_id) await getCache(COURSE_MEMBERS_NS).clear(courseMembersPrefix(before.home_course_id)).catch(() => {})
}

/** Every active host, as members see them, by name. Throws on a failed read. */
export async function loadHostIntroductions(admin: AdminClient): Promise<HostIntroduction[]> {
  const hosts = await admin.from('hosts').select('member_id').eq('status', 'active')
  if (hosts.error) throw new Error(hosts.error.message)
  const ids = (hosts.data ?? []).map(h => h.member_id as string).filter(Boolean)
  if (ids.length === 0) return []

  const [members, profiles, rows, venues] = await Promise.all([
    admin.from('members').select('id, first_name, last_name').in('id', ids),
    admin.from('member_profiles').select('id, role_title, business_name, industry_category, linkedin_url, avatar_url').in('id', ids),
    admin.from('host_profiles').select(CLUB_COLUMNS).in('member_id', ids),
    venuesOfHosts(admin, ids),
  ])
  const failed = members.error ?? profiles.error ?? rows.error
  if (failed) throw new Error(failed.message)

  const profileOf = new Map((profiles.data ?? []).map(p => [p.id as string, p]))
  const rowOf = new Map(((rows.data ?? []) as ClubRow[]).map(r => [r.member_id, r]))
  return (members.data ?? [])
    .map(m => {
      const id = m.id as string
      const p = profileOf.get(id)
      const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
      const club = hostClub(rowOf.get(id), venues.get(id) ?? [], id)
      return {
        id,
        name: titleCaseName(`${m.first_name ?? ''} ${m.last_name ?? ''}`),
        avatar_url: text(p?.avatar_url) || null,
        title: text(p?.role_title),
        company: text(p?.business_name),
        industry: text(p?.industry_category),
        club: club.club_name,
        town: club.club_town,
        club_website: webAddress(club.club_website),
        linkedin: linkedinAddress(p?.linkedin_url as string | null | undefined),
        message: rowOf.get(id)?.message ?? '',
      }
    })
    .filter(h => h.name)
    .sort((a, b) => a.name.localeCompare(b.name))
}
