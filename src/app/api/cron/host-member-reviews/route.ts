export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store' // else Supabase reads are cached for a year (CLAUDE.md, gotcha 7)

// GET /api/cron/host-member-reviews
// Runs hourly (vercel.json: "30 * * * *"; public in middleware, checks
// CRON_SECRET).
//
// Greg (2026-12-05): when a member joins, every host is sent their name,
// title, company and LinkedIn and asked whether to restrict them from the
// host's events (Host → Members). One email and push per host per run, naming
// everyone who joined since the last. A member counts once they're listed in
// the directory (named, with a membership tag); everyone who was a member
// before 20261206000002 is marked as already sent.
//
// A new member the host's excluded industries or jobs already match is marked
// so in that host's copy (src/lib/hosts/exclusions.ts).
//
// Not sent to admins (Greg's events have no exclusivity) or to a host about
// themselves. Each member is claimed in host_review_notices before anything is
// sent, so a rerun never sends twice; a failed send isn't retried.
// `?dry=1` reports without claiming or sending.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { notifyMember } from '@/lib/notify'
import { NotificationTemplates } from '@/lib/push'
import { listedInDirectory } from '@/lib/members/directory'
import { nameOrEmail } from '@/lib/utils'
import { excludedMemberLine, newMemberLine } from '@/lib/hosts/restrictions'
import { exclusionReason, type HostExclusions } from '@/lib/hosts/exclusions'
import { allExclusions } from '@/lib/hosts/restrictions-store'
import { HOST_EMAILS_HELD } from '@/lib/hosts/email-hold'
import { logger } from '@/lib/logger'

const PAGE = 1000

export async function GET(request: NextRequest) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  }
  const dry = request.nextUrl.searchParams.get('dry') === '1'
  // Nothing is claimed, so whoever joins meanwhile is announced afterwards.
  if (HOST_EMAILS_HELD && !dry) return NextResponse.json({ ok: true, held: true })
  const admin = createAdminClient()

  try {
    const sent = new Set<string>()
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await admin.from('host_review_notices').select('member_id').order('member_id').range(from, from + PAGE - 1)
      if (error) throw new Error(`notices: ${error.message}`)
      ;(data ?? []).forEach(r => sent.add(r.member_id as string))
      if ((data ?? []).length < PAGE) break
    }

    const fresh: { id: string; first_name: string | null; last_name: string | null; email: string | null }[] = []
    for (let from = 0; ; from += PAGE) {
      const { data, error } = await admin
        .from('members')
        .select('id, first_name, last_name, email, ghl_tags')
        .eq('membership_status', 'active')
        .order('id')
        .range(from, from + PAGE - 1)
      if (error) throw new Error(`members: ${error.message}`)
      for (const m of data ?? []) if (!sent.has(m.id as string) && listedInDirectory(m, null)) fresh.push(m)
      if ((data ?? []).length < PAGE) break
    }
    if (fresh.length === 0) return NextResponse.json({ ok: true, members: 0, hosts: 0 })

    // Claim first. Only the rows this run inserted are ours to announce.
    let claimed = fresh
    if (!dry) {
      const { data, error } = await admin
        .from('host_review_notices')
        .upsert(fresh.map(m => ({ member_id: m.id })), { onConflict: 'member_id', ignoreDuplicates: true })
        .select('member_id')
      if (error) throw new Error(`claim: ${error.message}`)
      const mine = new Set((data ?? []).map(r => r.member_id as string))
      claimed = fresh.filter(m => mine.has(m.id))
    }
    if (claimed.length === 0) return NextResponse.json({ ok: true, members: 0, hosts: 0 })

    const { data: profiles } = await admin.from('member_profiles').select('id, role_title, business_name, industry_category').in('id', claimed.map(m => m.id))
    const profileOf = new Map((profiles ?? []).map(p => [p.id as string, p]))
    const people = claimed.map(m => {
      const p = profileOf.get(m.id)
      const name = nameOrEmail(`${m.first_name ?? ''} ${m.last_name ?? ''}`, m.email) || 'A new member'
      const title = (p?.role_title as string | null) ?? ''
      const company = (p?.business_name as string | null) ?? ''
      const industry = (p?.industry_category as string | null) ?? ''
      return { id: m.id, title, company, industry, line: newMemberLine({ name, title, company }) }
    })
    // The members are claimed by now, so an unreadable table must not stop the
    // email: it goes without the note.
    const exclusionsByHost = await allExclusions(admin).catch(err => {
      logger.error('host-member-reviews: exclusions could not be read', { action: 'cron.host_member_reviews', errorMessage: err instanceof Error ? err.message : String(err) })
      return new Map<string, HostExclusions>()
    })

    const { data: hosts, error: hostsError } = await admin
      .from('hosts')
      .select('member_id, member:members!hosts_member_id_fkey(is_admin)')
      .eq('status', 'active')
    if (hostsError) throw new Error(`hosts: ${hostsError.message}`)
    const hostIds = ((hosts ?? []) as unknown as { member_id: string; member: { is_admin: boolean } | { is_admin: boolean }[] | null }[])
      .filter(h => !(Array.isArray(h.member) ? h.member[0]?.is_admin : h.member?.is_admin))
      .map(h => h.member_id)

    let notified = 0
    for (const hostId of hostIds) {
      const about = people.filter(p => p.id !== hostId)
      if (about.length === 0) continue
      const exclusions = exclusionsByHost.get(hostId)
      const lines = about.map(p => (exclusions && exclusionReason(exclusions, p) !== null ? excludedMemberLine(p.line) : p.line))
      if (!dry) await notifyMember(hostId, NotificationTemplates.hostReviewOfNewMembers(lines, about[0]!.id))
      notified++
    }

    logger.info('host-member-reviews complete', { action: 'cron.host_member_reviews', metadata: { members: claimed.length, hosts: notified, dry } })
    return NextResponse.json({ ok: true, dry, members: claimed.length, hosts: notified, lines: dry ? people.map(p => p.line) : undefined })
  } catch (err) {
    logger.error('host-member-reviews failed', { action: 'cron.host_member_reviews', errorMessage: err instanceof Error ? err.message : String(err) })
    return NextResponse.json({ error: err instanceof Error ? err.message : 'failed' }, { status: 500 })
  }
}
