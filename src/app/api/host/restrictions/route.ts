export const dynamic = 'force-dynamic'

// GET /api/host/restrictions
//   → { members: [{ id, name, title, company, industry, linkedin, avatar_url,
//       community, likely, choice }], exclusions, suggested_words }
//   choice is the host's own word on that person: restricted, allowed (let in
//   although their exclusions match) or null.
//   Every member (all communities: any member may join any region's events),
//   likely competitors first.
// PUT /api/host/restrictions   { member_id, restricted: boolean | null }
//   Restricts that member from this host's events, or lifts it. Nobody is
//   told; a member already on one of the host's events keeps it.
//   Null forgets the choice (an exception removed on Your Host Profile).
//   Returns the choice now on record.
// PUT /api/host/restrictions   { exclusions: { industries, words } }
//   Replaces the industries and jobs kept out of this host's events.
//
// Hosts only (withHostAuth). Rules: src/lib/hosts/restrictions.ts and exclusions.ts.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withHostAuth } from '@/lib/auth/with-host-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { validateUUID } from '@/lib/validation'
import { listedInDirectory } from '@/lib/members/directory'
import { communityFromTags } from '@/lib/ghl/profile-fields'
import { nameOrEmail } from '@/lib/utils'
import { reviewOrder, suggestedExclusionWords, type ReviewPerson } from '@/lib/hosts/restrictions'
import { parseExclusions, type HostChoice } from '@/lib/hosts/exclusions'
import { allowedByHost, clearChoice, exclusionsOfHost, restrictedByHost, saveExclusions, setRestricted } from '@/lib/hosts/restrictions-store'

const PAGE = 1000

type MemberRow = { id: string; first_name: string | null; last_name: string | null; email: string | null; ghl_tags: string[] | null; membership_status: string }
type ProfileRow = { id: string; role_title: string | null; business_name: string | null; industry_category: string | null; linkedin_url: string | null; avatar_url: string | null }

async function readAll<T>(query: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; ; from += PAGE) {
    const { data, error } = await query(from, from + PAGE - 1)
    if (error) throw new Error(error.message)
    out.push(...(data ?? []))
    if ((data ?? []).length < PAGE) return out
  }
}

export const GET = withHostAuth(async (_req: NextRequest, ctx) => {
  const admin = createAdminClient()
  try {
    const members = (await readAll<MemberRow>((a, b) =>
      admin.from('members').select('id, first_name, last_name, email, ghl_tags, membership_status').eq('membership_status', 'active').order('id').range(a, b),
    )).filter(m => listedInDirectory(m, null) || m.id === ctx.memberId)
    const ids = members.map(m => m.id)
    const profiles: ProfileRow[] = []
    for (let i = 0; i < ids.length; i += 200) {
      const { data, error } = await admin
        .from('member_profiles')
        .select('id, role_title, business_name, industry_category, linkedin_url, avatar_url')
        .in('id', ids.slice(i, i + 200))
      if (error) throw new Error(error.message)
      profiles.push(...((data ?? []) as ProfileRow[]))
    }
    const { data: reading } = await admin.from('member_match_profiles').select('industry').eq('member_id', ctx.memberId).maybeSingle()
    const profileOf = new Map(profiles.map(p => [p.id, p]))
    const [restricted, allowed, exclusions] = await Promise.all([
      restrictedByHost(admin, ctx.memberId),
      allowedByHost(admin, ctx.memberId),
      exclusionsOfHost(admin, ctx.memberId),
    ])
    const choiceOf = (id: string): HostChoice => (restricted.has(id) ? 'restricted' : allowed.has(id) ? 'allowed' : null)

    const people = members.map(m => {
      const p = profileOf.get(m.id)
      return {
        id: m.id,
        name: nameOrEmail(`${m.first_name ?? ''} ${m.last_name ?? ''}`, m.email) || 'Member',
        title: p?.role_title?.trim() ?? '',
        company: p?.business_name?.trim() ?? '',
        industry: p?.industry_category ?? '',
        linkedin: p?.linkedin_url?.trim() ?? '',
        avatar_url: p?.avatar_url ?? null,
        community: communityFromTags(m.ghl_tags ?? []),
      }
    })
    const me: ReviewPerson = people.find(p => p.id === ctx.memberId) ?? { id: ctx.memberId, name: '', title: '', company: '', industry: '', linkedin: '' }
    // The host's own industry from Curated Introductions when their profile has none.
    if (!me.industry) me.industry = (reading?.industry as string | null) ?? ''

    return NextResponse.json({
      members: reviewOrder(me, people).map(p => ({ ...p, choice: choiceOf(p.id) })),
      exclusions,
      suggested_words: suggestedExclusionWords(me.title),
    })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not load members' }, { status: 500 })
  }
})

export const PUT = withHostAuth(async (req: NextRequest, ctx) => {
  const body = (await req.json().catch(() => ({}))) as { member_id?: unknown; restricted?: unknown; exclusions?: unknown }
  if (body.exclusions !== undefined) {
    const parsed = parseExclusions(body.exclusions)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    try {
      await saveExclusions(createAdminClient(), ctx.memberId, parsed.value)
    } catch (err) {
      return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not save' }, { status: 500 })
    }
    return NextResponse.json({ exclusions: parsed.value })
  }
  const memberId = typeof body.member_id === 'string' ? body.member_id : ''
  if (!validateUUID(memberId, 'member_id').valid || (typeof body.restricted !== 'boolean' && body.restricted !== null)) {
    return NextResponse.json({ error: 'Pick a member' }, { status: 400 })
  }
  if (memberId === ctx.memberId) return NextResponse.json({ error: 'That’s you' }, { status: 400 })
  const admin = createAdminClient()
  const { data: exists } = await admin.from('members').select('id').eq('id', memberId).maybeSingle()
  if (!exists) return NextResponse.json({ error: 'That member no longer exists' }, { status: 404 })
  try {
    if (body.restricted === null) {
      await clearChoice(admin, ctx.memberId, memberId)
      return NextResponse.json({ member_id: memberId, choice: null })
    }
    const choice = await setRestricted(admin, ctx.memberId, memberId, body.restricted)
    return NextResponse.json({ member_id: memberId, choice })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not save' }, { status: 500 })
  }
})
