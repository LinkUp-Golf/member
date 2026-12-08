// Loading a partner's sign-ups for Admin → Partners and its CSV. Server-only.

import type { createAdminClient } from '@/lib/supabase-server'
import { lastTrialDay, type TrialReportRow } from './trial'

type AdminClient = ReturnType<typeof createAdminClient>

export interface TrialListRow extends TrialReportRow {
  id: string
  status: 'active' | 'ended' | 'converted'
  last_day: string
  signed_in: boolean
}

/** 'Jan 14 Aviara': an event joined, as the list and the CSV show it. */
export function eventLabel(date: string, venue: string | null): string {
  const day = new Date(`${date}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' })
  return venue ? `${day} ${venue}` : day
}

/** Every trial for this partner, newest first, with the events each has joined. */
export async function loadPartnerTrials(admin: AdminClient, partner: string): Promise<TrialListRow[]> {
  const { data: trials, error } = await admin
    .from('partner_trials')
    .select('id, first_name, last_name, email, phone, started_on, expires_on, code, status, ghl_contact_id')
    .eq('partner', partner)
    .order('created_at', { ascending: false })
  if (error) throw new Error(`trials: ${error.message}`)

  // Her member row exists once she has signed in; found by GHL contact.
  const contactIds = (trials ?? []).map(t => t.ghl_contact_id as string | null).filter((id): id is string => !!id)
  const { data: members } = contactIds.length
    ? await admin.from('members').select('id, ghl_contact_id').in('ghl_contact_id', contactIds)
    : { data: [] }
  const memberOf = new Map((members ?? []).map(m => [m.ghl_contact_id as string, m.id as string]))

  const memberIds = [...memberOf.values()]
  const { data: regs } = memberIds.length
    ? await admin.from('event_registrations').select('member_id, event_id').in('member_id', memberIds).eq('status', 'joined')
    : { data: [] }
  const eventIds = [...new Set((regs ?? []).map(r => r.event_id as string))]
  const { data: events } = eventIds.length
    ? await admin.from('events').select('id, event_date, course_id, status').in('id', eventIds)
    : { data: [] }
  const courseIds = [...new Set((events ?? []).map(e => e.course_id as string))]
  const { data: courses } = courseIds.length
    ? await admin.from('courses').select('id, name').in('id', courseIds)
    : { data: [] }
  const courseName = new Map((courses ?? []).map(c => [c.id as string, c.name as string]))
  const eventOf = new Map((events ?? []).filter(e => e.status !== 'cancelled').map(e => [e.id as string, e]))

  const eventsByMember = new Map<string, { date: string; label: string }[]>()
  for (const r of regs ?? []) {
    const e = eventOf.get(r.event_id as string)
    if (!e) continue
    const list = eventsByMember.get(r.member_id as string) ?? []
    list.push({ date: e.event_date as string, label: eventLabel(e.event_date as string, courseName.get(e.course_id as string) ?? null) })
    eventsByMember.set(r.member_id as string, list)
  }

  return (trials ?? []).map(t => {
    const memberId = t.ghl_contact_id ? memberOf.get(t.ghl_contact_id as string) : undefined
    const joined = (memberId ? eventsByMember.get(memberId) ?? [] : []).sort((a, b) => a.date.localeCompare(b.date))
    return {
      id: t.id as string,
      first_name: t.first_name as string,
      last_name: t.last_name as string,
      email: t.email as string,
      phone: t.phone as string,
      started_on: t.started_on as string,
      code: t.code as string,
      events: joined.map(j => j.label),
      status: t.status as TrialListRow['status'],
      last_day: lastTrialDay(t.expires_on as string),
      signed_in: !!memberId,
    }
  })
}
