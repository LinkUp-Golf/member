// Host assessments: reading who is due, and carrying out a decision. The rules
// are ./assessment.ts. Server-only; service-role client.

import type { createAdminClient } from '@/lib/supabase-server'
import { addContactTagsStrict, getContactByIdStrict, removeContactTagsStrict } from '@/lib/ghl/client'
import { hasMembershipTag, hostGraceSlugs } from '@/lib/ghl/tags'
import { invalidateMembershipCache } from '@/lib/auth/ghl-validator'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { sendEmailToMember } from '@/lib/email/send'
import { kept } from '@/lib/notify'
import { NotificationTemplates } from '@/lib/push'
import { syncMember } from '@/lib/sync'
import { repairContactId } from '@/lib/sync/contact-repair'
import { addDays } from '@/lib/partners/trial'
import { isProductionApp } from '@/lib/venues/slot-release-notice'
import { nameOrEmail } from '@/lib/utils'
import { logger } from '@/lib/logger'
import type { GHLContact } from '@/types'
import { assessmentState, reviewOn, revokePlan, type AssessmentState, type LastDecision } from './assessment'

type AdminClient = ReturnType<typeof createAdminClient>

const PAGE = 1000
/** How long a revocation stays on the screen once nothing is left to do about it. */
const RECENT_DAYS = 60

export const assessmentToday = (now: Date = new Date()): string => todayAtVenue(AVIARA_TIMEZONE, now)

type OneOrMany<T> = T | T[] | null
const one = <T,>(v: OneOrMany<T>): T | null => (Array.isArray(v) ? v[0] ?? null : v)

interface NamedMember {
  first_name: string | null
  last_name: string | null
  email: string | null
}
const nameOf = (m: NamedMember | null, fallback: string) =>
  nameOrEmail(`${m?.first_name ?? ''} ${m?.last_name ?? ''}`, m?.email) || fallback

export interface AssessedHost {
  id: string
  name: string
  state: AssessmentState
  /** Continue's review day, while it holds. */
  review_on: string | null
  last_event: string | null
  next_event: string | null
  events_ahead: number
  venues: string[]
  /** They hold a member tag besides hosting, so probably a subscription. */
  own_membership: boolean
  notified: boolean
}

export interface RevokedHost {
  id: string
  name: string
  email: string | null
  /** The San Diego day it was decided. */
  decided_on: string
  had_membership: boolean
  /** Their last day with member access, when hosting was their only membership. */
  access_until: string | null
  grace_ended: boolean
  billing_resumed: boolean
  /** Scheduled events that still name them as host, for reassigning. */
  events_ahead: EventLite[]
}

interface EventLite { id: string; date: string; venue: string }

/** Every event not cancelled, by its host, oldest first. */
async function eventsByHost(admin: AdminClient, memberIds: readonly string[], from?: string): Promise<Map<string, EventLite[]>> {
  const out = new Map<string, EventLite[]>()
  if (memberIds.length === 0) return out
  for (let offset = 0; ; offset += PAGE) {
    let q = admin
      .from('events')
      .select('id, host_member_id, event_date, course:courses(name)')
      .in('host_member_id', [...memberIds])
      .neq('status', 'cancelled')
    if (from) q = q.gte('event_date', from)
    const { data, error } = await q.order('event_date').order('id').range(offset, offset + PAGE - 1)
    if (error) throw new Error(`events: ${error.message}`)
    for (const e of (data ?? []) as unknown as { id: string; host_member_id: string; event_date: string; course: OneOrMany<{ name: string }> }[]) {
      const list = out.get(e.host_member_id) ?? []
      list.push({ id: e.id, date: e.event_date, venue: one(e.course)?.name ?? '' })
      out.set(e.host_member_id, list)
    }
    if ((data ?? []).length < PAGE) return out
  }
}

/** Every active host who isn't an admin, with where they stand today. Throws on a failed read. */
export async function loadAssessments(admin: AdminClient, today: string): Promise<AssessedHost[]> {
  const { data, error } = await admin
    .from('hosts')
    .select('id, member_id, name, assessment_notified_at, member:members!hosts_member_id_fkey(first_name, last_name, email, is_admin, ghl_tags)')
    .eq('status', 'active')
  if (error) throw new Error(`hosts: ${error.message}`)
  type Row = {
    id: string; member_id: string; name: string; assessment_notified_at: string | null
    member: OneOrMany<NamedMember & { is_admin: boolean | null; ghl_tags: string[] | null }>
  }
  const hosts = ((data ?? []) as unknown as Row[]).filter(h => !one(h.member)?.is_admin)
  if (hosts.length === 0) return []
  const hostIds = hosts.map(h => h.id)

  const [events, decisions, venues] = await Promise.all([
    eventsByHost(admin, hosts.map(h => h.member_id)),
    admin.from('host_assessments').select('host_id, decision, review_on').in('host_id', hostIds).order('decided_at', { ascending: false }),
    admin.from('host_venues').select('host_id, course:courses(name)').in('host_id', hostIds).eq('status', 'approved'),
  ])
  if (decisions.error) throw new Error(`decisions: ${decisions.error.message}`)
  if (venues.error) throw new Error(`venues: ${venues.error.message}`)

  const last = new Map<string, LastDecision>()
  for (const d of (decisions.data ?? []) as (LastDecision & { host_id: string })[]) {
    if (!last.has(d.host_id)) last.set(d.host_id, d)
  }
  const venueNames = new Map<string, string[]>()
  for (const v of (venues.data ?? []) as unknown as { host_id: string; course: OneOrMany<{ name: string }> }[]) {
    const name = one(v.course)?.name
    if (name) venueNames.set(v.host_id, [...(venueNames.get(v.host_id) ?? []), name].sort())
  }

  return hosts
    .map(h => {
      const member = one(h.member)
      const dates = (events.get(h.member_id) ?? []).map(e => e.date)
      const ahead = dates.filter(d => d >= today)
      const decision = last.get(h.id) ?? null
      const state = assessmentState(dates, decision, today)
      return {
        id: h.id,
        name: nameOf(member, h.name),
        state,
        review_on: state === 'continued' ? decision?.review_on ?? null : null,
        last_event: dates.filter(d => d < today).at(-1) ?? null,
        next_event: ahead[0] ?? null,
        events_ahead: ahead.length,
        venues: venueNames.get(h.id) ?? [],
        own_membership: hasMembershipTag(member?.ghl_tags ?? []),
        notified: !!h.assessment_notified_at,
      }
    })
    .sort((a, b) => a.name.localeCompare(b.name))
}

/** Revocations of the last 60 days, and older ones with something still to do. */
export async function loadRevoked(admin: AdminClient, today: string): Promise<RevokedHost[]> {
  const { data, error } = await admin
    .from('host_assessments')
    .select('id, member_id, decided_at, had_membership, grace_ends_on, grace_ended_at, billing_resumed_at, member:members!host_assessments_member_id_fkey(first_name, last_name, email), host:hosts(status)')
    .eq('decision', 'revoke')
    .order('decided_at', { ascending: false })
    .limit(200)
  if (error) throw new Error(`revoked: ${error.message}`)
  type Row = {
    id: string; member_id: string; decided_at: string; had_membership: boolean | null; grace_ends_on: string | null
    grace_ended_at: string | null; billing_resumed_at: string | null
    member: OneOrMany<NamedMember>; host: OneOrMany<{ status: string }>
  }
  // Someone made a host again since has nothing left here; the newest row per person counts.
  const newest = new Map<string, Row>()
  for (const r of (data ?? []) as unknown as Row[]) {
    if (one(r.host)?.status !== 'active' && !newest.has(r.member_id)) newest.set(r.member_id, r)
  }
  const events = await eventsByHost(admin, [...newest.keys()], today)
  const cutoff = addDays(today, -RECENT_DAYS)
  return [...newest.values()]
    .map(r => ({
      id: r.id,
      name: nameOf(one(r.member), 'Member'),
      email: one(r.member)?.email ?? null,
      decided_on: assessmentToday(new Date(r.decided_at)),
      had_membership: !!r.had_membership,
      access_until: r.grace_ends_on ? addDays(r.grace_ends_on, -1) : null,
      grace_ended: !!r.grace_ended_at,
      billing_resumed: !!r.billing_resumed_at,
      events_ahead: events.get(r.member_id) ?? [],
    }))
    .filter(r => r.decided_on >= cutoff || r.events_ahead.length > 0 || (r.had_membership && !r.billing_resumed))
}

export type DecisionResult = { ok: true; review_on?: string } | { ok: false; status: number; error: string }

const refuse = (status: number, error: string): DecisionResult => ({ ok: false, status, error })

async function findHost(admin: AdminClient, hostId: string) {
  const { data, error } = await admin
    .from('hosts')
    .select('id, member_id, status, member:members!hosts_member_id_fkey(first_name, is_admin, ghl_contact_id)')
    .eq('id', hostId)
    .maybeSingle()
  if (error) throw new Error(`host: ${error.message}`)
  if (!data) return null
  type Member = { first_name: string | null; is_admin: boolean | null; ghl_contact_id: string | null }
  return {
    id: data.id as string,
    member_id: data.member_id as string,
    status: data.status as string,
    member: one(data.member as unknown as OneOrMany<Member>),
  }
}

/** Keep a host; they aren't asked about again until the review day. */
export async function continueHost(admin: AdminClient, hostId: string, adminId: string, now: Date = new Date()): Promise<DecisionResult> {
  const host = await findHost(admin, hostId)
  if (!host) return refuse(404, 'Host not found')
  if (host.status !== 'active') return refuse(409, 'They’re no longer a host.')
  const review = reviewOn(assessmentToday(now))
  const { error } = await admin.from('host_assessments').insert({
    host_id: host.id, member_id: host.member_id, decision: 'continue', decided_by: adminId, decided_at: now.toISOString(), review_on: review,
  })
  if (error) throw new Error(error.message)
  await admin.from('hosts').update({ assessment_notified_at: null }).eq('id', host.id)
  return { ok: true, review_on: review }
}

/**
 * End a host: the host tag off in GHL, the grace tag on where hosting was
 * their only membership, the app synced, and the member emailed.
 *
 * The host row is claimed first, so a double click ends and emails them once.
 * The decision is written before GHL is touched, since the grace is ended from
 * it. If GHL refuses, everything is put back and nothing is sent. The grace
 * tag goes on before the host tag comes off, so there's no moment without
 * access.
 *
 * Only the live app may do it: staging reads and writes the same GHL account,
 * so a test click there would end a real host.
 */
export async function revokeHost(admin: AdminClient, hostId: string, adminId: string, now: Date = new Date()): Promise<DecisionResult> {
  const host = await findHost(admin, hostId)
  if (!host) return refuse(404, 'Host not found')
  if (host.status !== 'active') return refuse(409, 'They’re no longer a host.')
  if (!isProductionApp(process.env.NEXT_PUBLIC_APP_URL)) return refuse(409, 'Revoke only works in the live app, because this one shares its GHL contacts.')
  if (host.member?.is_admin) return refuse(400, 'An admin’s host status is changed in GHL.')

  const contactId = host.member?.ghl_contact_id ?? null
  let contact: GHLContact | null
  try {
    contact = (contactId ? await getContactByIdStrict(contactId) : null) ?? (await repairContactId(admin, host.member_id, contactId))
  } catch {
    return refuse(502, 'GHL can’t be reached. Nothing was changed; please try again.')
  }
  if (!contact) return refuse(409, 'GHL has no contact for this host, so their host tag can’t be removed.')

  const { data: claimed, error: claimError } = await admin
    .from('hosts').update({ status: 'suspended', assessment_notified_at: null }).eq('id', host.id).eq('status', 'active').select('id')
  if (claimError) throw new Error(claimError.message)
  if (!claimed?.length) return refuse(409, 'They’re no longer a host.')
  const putBack = async () => { await admin.from('hosts').update({ status: 'active' }).eq('id', host.id) }

  const plan = revokePlan(contact.tags ?? [], assessmentToday(now))
  const { data: row, error: rowError } = await admin
    .from('host_assessments')
    .insert({
      host_id: host.id, member_id: host.member_id, decision: 'revoke', decided_by: adminId, decided_at: now.toISOString(),
      had_membership: plan.hadMembership, grace_ends_on: plan.graceEndsOn,
    })
    .select('id')
    .single()
  if (rowError || !row) {
    await putBack()
    throw new Error(rowError?.message ?? 'the decision could not be saved')
  }

  try {
    await addContactTagsStrict(contact.id, plan.add)
    await removeContactTagsStrict(contact.id, plan.remove)
  } catch (err) {
    logger.error('Host not revoked: GHL refused the tag change', { action: 'host_assessment.revoke', errorMessage: String(err), metadata: { host_id: host.id } })
    await removeContactTagsStrict(contact.id, plan.add).catch(() => {})
    await admin.from('host_assessments').delete().eq('id', row.id)
    await putBack()
    return refuse(502, 'GHL didn’t accept the change, so they’re still a host. Please try again.')
  }

  // From here they are revoked. A failed sync is caught up by their next
  // request or tonight's reconcile, both of which read the tags.
  try {
    const synced = await syncMember({
      contact: { ...contact, tags: plan.tags },
      userId: host.member_id,
      ctx: { supabase: admin, requestId: `host-revoke-${row.id}` },
    })
    if (!synced.success) throw new Error(synced.error)
  } catch (err) {
    logger.warn('Revoked host not synced yet', { action: 'host_assessment.revoke', errorMessage: String(err), metadata: { host_id: host.id } })
  }
  await invalidateMembershipCache(host.member_id)

  const lastDay = plan.graceEndsOn ? addDays(plan.graceEndsOn, -1) : null
  void kept(sendEmailToMember(host.member_id, NotificationTemplates.hostStatusRevoked(host.member?.first_name ?? '', plan.hadMembership, lastDay)))
  return { ok: true }
}

/** An admin has resumed the revoked host's Stripe subscription by hand. */
export async function markBillingResumed(admin: AdminClient, assessmentId: string, now: Date = new Date()): Promise<boolean> {
  const { data, error } = await admin
    .from('host_assessments').update({ billing_resumed_at: now.toISOString() }).eq('id', assessmentId).eq('decision', 'revoke').select('id')
  if (error) throw new Error(error.message)
  return !!data?.length
}

/**
 * The first day without access for a revoked host on their grace days, or null
 * when nothing limits them. Fails open, as trialExpiryFor does: the tag comes
 * off at the end either way.
 */
export async function hostGraceEndFor(admin: AdminClient, memberId: string, isAdmin: boolean): Promise<string | null> {
  if (isAdmin) return null
  const { data: member } = await admin.from('members').select('ghl_tags').eq('id', memberId).maybeSingle()
  const tags = (member?.ghl_tags as string[] | null) ?? []
  if (hostGraceSlugs(tags).length === 0 || hasMembershipTag(tags)) return null
  const { data, error } = await admin
    .from('host_assessments')
    .select('grace_ends_on')
    .eq('member_id', memberId)
    .not('grace_ends_on', 'is', null)
    .is('grace_ended_at', null)
    .order('grace_ends_on', { ascending: false })
    .limit(1)
    .maybeSingle()
  if (error) {
    logger.warn('Host grace unreadable; not limiting the event date', { action: 'host_assessment.grace', errorMessage: error.message })
    return null
  }
  return (data?.grace_ends_on as string | undefined) ?? null
}
