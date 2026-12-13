// The business dashboard's server side: who may open it, and loading a
// community's slots and members for the Community Mix widget. Server-only.
//
// Who: admins, and anyone on dashboard_viewers (by address). A viewer sees the
// widget's totals only; member names and the classifying tools are admins'.

import type { createAdminClient } from '@/lib/supabase-server'
import { holdsCommunityMembership } from '@/lib/members/directory'
import {
  buildMix,
  levelFromTitle,
  needsClassifying,
  stageFromSize,
  suggestSlots,
  isLevel,
  isStage,
  type Level,
  type Mix,
  type MixMember,
  type MixSlot,
  type Stage,
} from './mix'

type Admin = ReturnType<typeof createAdminClient>

export const normaliseEmail = (email: string) => email.trim().toLowerCase()

/** Whether this user may open the dashboard. Fails closed. */
export async function canViewInsights(admin: Admin, viewer: { isAdmin: boolean; email: string | null | undefined }): Promise<boolean> {
  if (viewer.isAdmin) return true
  if (!viewer.email) return false
  const { data, error } = await admin
    .from('dashboard_viewers')
    .select('email')
    .eq('email', normaliseEmail(viewer.email))
    .maybeSingle()
  return !error && !!data
}

/** Whether this member is an admin, read from the row. Fails closed. */
export async function isAdminMember(admin: Admin, memberId: string): Promise<boolean> {
  const { data, error } = await admin.from('members').select('is_admin').eq('id', memberId).maybeSingle()
  return !error && !!data?.is_admin
}

export interface CommunityRow {
  id: string
  name: string
  slug: string
  membership_tag: string | null
  mix_decision_maker_min: number
  mix_startup_max: number
  mix_enterprise_max: number
}

const COMMUNITY_FIELDS = 'id, name, slug, membership_tag, mix_decision_maker_min, mix_startup_max, mix_enterprise_max'

export async function loadCommunities(admin: Admin): Promise<CommunityRow[]> {
  const { data, error } = await admin.from('communities').select(COMMUNITY_FIELDS).eq('active', true).order('name')
  if (error) throw new Error(error.message)
  return (data ?? []) as CommunityRow[]
}

interface SlotRow { id: string; category: string; name: string; target: number; watch: 'none' | 'strict'; sort_order: number }

export async function loadSlots(admin: Admin, communityId: string): Promise<MixSlot[]> {
  const { data, error } = await admin
    .from('community_slots')
    .select('id, category, name, target, watch, sort_order')
    .eq('community_id', communityId)
    .eq('active', true)
  if (error) throw new Error(error.message)
  return ((data ?? []) as SlotRow[]).map(s => ({
    id: s.id, category: s.category, name: s.name, target: s.target, watch: s.watch, sortOrder: s.sort_order,
  }))
}

/** A community member as the admin's classifying list shows them. */
export interface ClassifiedMember extends MixMember {
  name: string
  email: string | null
  title: string | null
  company: string | null
  industry: string | null
  companySize: string | null
  needsClassifying: boolean
  suggested: { slotIds: string[]; level: Level | null; stage: Stage | null }
}

type One<T> = T | T[] | null
const one = <T,>(v: One<T> | undefined): T | null => (Array.isArray(v) ? v[0] ?? null : v ?? null)

interface MemberRow {
  id: string
  first_name: string | null
  last_name: string | null
  email: string | null
  ghl_tags: string[] | null
  profile: One<{ role_title: string | null; business_name: string | null; industry_category: string | null }>
  match: One<{ industry: string | null; company_size: string | null }>
  mix: One<{ level: string | null; company_stage: string | null }>
  slots: { slot_id: string }[] | null
}

const fullName = (m: MemberRow) => `${m.first_name ?? ''} ${m.last_name ?? ''}`.replace(/\s+/g, ' ').trim()

/**
 * The community's members: active, and carrying its membership tag (the same
 * tag that decides which community a member is in) or hosting in it (a host
 * is a member of their community, Greg 2026-12-12). Every member is returned
 * with what the admin needs to classify them; viewers get only the totals.
 */
export async function loadCommunityMembers(admin: Admin, community: CommunityRow, slots: readonly MixSlot[]): Promise<ClassifiedMember[]> {
  const tag = community.membership_tag?.trim().toLowerCase()
  if (!tag) return []

  const { data, error } = await admin
    .from('members')
    .select(
      'id, first_name, last_name, email, ghl_tags, ' +
      'profile:member_profiles(role_title, business_name, industry_category), ' +
      'match:member_match_profiles(industry, company_size), ' +
      // Named: the table also points at members through classified_by.
      'mix:member_mix_profiles!member_mix_profiles_member_id_fkey(level, company_stage), ' +
      'slots:member_mix_slots(slot_id)'
    )
    .eq('membership_status', 'active')
  if (error) throw new Error(error.message)

  const slotIds = new Set(slots.map(s => s.id))
  return ((data ?? []) as unknown as MemberRow[])
    .filter(m => holdsCommunityMembership(m, tag, community.slug))
    .map(m => {
      const profile = one(m.profile)
      const match = one(m.match)
      const mix = one(m.mix)
      const title = profile?.role_title?.trim() || null
      const company = profile?.business_name?.trim() || null
      const industry = match?.industry?.trim() || profile?.industry_category?.trim() || null
      const level = isLevel(mix?.level) ? mix.level : null
      const stage = isStage(mix?.company_stage) ? mix.company_stage : null
      const memberSlotIds = (m.slots ?? []).map(s => s.slot_id).filter(id => slotIds.has(id))
      return {
        id: m.id,
        name: fullName(m),
        email: m.email,
        title,
        company,
        industry,
        companySize: match?.company_size ?? null,
        slotIds: memberSlotIds,
        level,
        stage,
        needsClassifying: needsClassifying({ slotIds: memberSlotIds, level }, slotIds),
        suggested: {
          slotIds: suggestSlots({ title, company, industry }, slots),
          level: levelFromTitle(title),
          stage: stageFromSize(match?.company_size),
        },
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

export interface CommunityMix {
  community: CommunityRow
  slots: MixSlot[]
  members: ClassifiedMember[]
  mix: Mix
}

export async function loadCommunityMix(admin: Admin, community: CommunityRow): Promise<CommunityMix> {
  const slots = await loadSlots(admin, community.id)
  const members = await loadCommunityMembers(admin, community, slots)
  const mix = buildMix(slots, members, {
    decisionMakerMin: community.mix_decision_maker_min,
    startupMax: community.mix_startup_max,
    enterpriseMax: community.mix_enterprise_max,
  })
  return { community, slots, members, mix }
}
