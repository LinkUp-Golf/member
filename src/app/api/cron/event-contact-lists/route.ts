export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store' // else Supabase reads are cached for a year (CLAUDE.md, gotcha 7)

// GET /api/cron/event-contact-lists
// Runs hourly (vercel.json). From 9 AM venue time the day after a round on the
// community calendar, everyone who played gets the contact information of
// everyone who played (Greg, 2026-12-02): one email each, the list in the body
// and as a CSV attachment. The wait is so an admin can take no-shows off the
// event's Players list first. One list per venue-day; once, claimed on
// events.contact_list_sent_at before sending. Rules: src/lib/events/contact-list.ts.
//
// ?dry=1 lists what would be sent and sends nothing. ?now=<ISO> runs as of
// another moment (with ?dry=1, to look at a past day).

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { logger } from '@/lib/logger'
import { sendEmail } from '@/lib/email/client'
import { filterSuppressed } from '@/lib/email/suppression'
import { renderNotificationEmail } from '@/lib/email/template'
import { absoluteUrl, assetUrl, listUnsubscribeHeaders, LOGO_PATH, unsubscribeUrl } from '@/lib/email/send'
import {
  CONTACT_LIST_MESSAGE,
  CONTACT_LIST_SUBJECT,
  contactCsv,
  contactCsvFilename,
  contactGroups,
  contactListDue,
  contactListHtml,
  contactListText,
  guestPerson,
  personName,
  sortPeople,
  worthSending,
  type ContactEvent,
  type ContactPerson,
  type ContactRegistration,
} from '@/lib/events/contact-list'

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  }

  const dry = request.nextUrl.searchParams.get('dry') === '1'
  const nowParam = request.nextUrl.searchParams.get('now')
  const now = nowParam && !Number.isNaN(Date.parse(nowParam)) ? new Date(nowParam) : new Date()

  const admin = createAdminClient()
  const day = (offset: number) => new Date(now.getTime() + offset * 864e5).toISOString().slice(0, 10)
  let query = admin
    .from('events')
    .select('id, course_id, event_date, host_member_id')
    .neq('status', 'cancelled')
    .gte('event_date', day(-2))
    .lte('event_date', day(0))
  if (!dry) query = query.is('contact_list_sent_at', null)
  const { data: eventData, error } = await query
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const candidates = (eventData ?? []) as ContactEvent[]
  if (candidates.length === 0) return NextResponse.json({ ok: true, groups: 0, sent: 0 })

  const courseIds = [...new Set(candidates.map(e => e.course_id))]
  const { data: courses } = await admin.from('courses').select('id, name, timezone').in('id', courseIds)
  const courseById = new Map((courses ?? []).map(c => [c.id as string, c as { id: string; name: string; timezone: string | null }]))
  const events = candidates.filter(e => contactListDue(e.event_date, courseById.get(e.course_id)?.timezone || AVIARA_TIMEZONE, now))
  if (events.length === 0) return NextResponse.json({ ok: true, groups: 0, sent: 0 })

  const { data: regs, error: regError } = await admin
    .from('event_registrations')
    .select('event_id, member_id, status, awaiting_confirmation, guest_names, guests_requested')
    .in('event_id', events.map(e => e.id))
    .eq('status', 'joined')
  if (regError) return NextResponse.json({ error: regError.message }, { status: 500 })

  const groups = contactGroups(events, (regs ?? []) as ContactRegistration[])
  const memberIds = [...new Set(groups.flatMap(g => g.memberIds))]
  const [{ data: members, error: membersError }, { data: profiles, error: profilesError }] = await Promise.all([
    // A member who asked to be left out is neither listed nor sent it.
    admin.from('members').select('id, first_name, last_name, email').in('id', memberIds).eq('contact_list_excluded', false),
    // Keyed by the member's id in `id`; member_profiles has no member_id column.
    admin.from('member_profiles').select('id, business_name, role_title, linkedin_url').in('id', memberIds),
  ])
  // Unreadable is not blank: stop, and the next hourly run tries again,
  // rather than send everyone a list with the details missing.
  if (membersError || profilesError) {
    const message = (membersError ?? profilesError)?.message ?? 'unreadable'
    logger.error('event-contact-lists: members or profiles unreadable', { action: 'cron.event_contact_lists', errorMessage: message })
    return NextResponse.json({ error: message }, { status: 500 })
  }
  const profileOf = new Map((profiles ?? []).map(p => [p.id as string, p]))
  const personOf = new Map<string, ContactPerson>(
    (members ?? []).map(m => {
      const p = profileOf.get(m.id as string)
      const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
      return [
        m.id as string,
        {
          memberId: m.id as string,
          firstName: personName(m.first_name as string),
          lastName: personName(m.last_name as string),
          title: text(p?.role_title),
          organization: text(p?.business_name),
          linkedin: text(p?.linkedin_url),
          email: text(m.email),
        },
      ]
    }),
  )

  const report: { venue: string; date: string; players: string[]; emailed: number }[] = []
  let sent = 0
  let failed = 0
  try {
    for (const g of groups) {
      const venue = courseById.get(g.courseId)?.name ?? 'LinkUp Golf'
      const people = sortPeople([
        ...g.memberIds.map(id => personOf.get(id)).filter((p): p is ContactPerson => !!p),
        ...g.guestNames.map(guestPerson),
      ])
      const players = people.map(p => `${p.firstName} ${p.lastName}`.trim())
      if (!worthSending(people)) {
        report.push({ venue, date: g.date, players, emailed: 0 })
        continue
      }
      const addresses = people.filter(p => p.memberId && p.email).map(p => p.email)
      if (dry) {
        report.push({ venue, date: g.date, players, emailed: addresses.length })
        continue
      }

      // Claim the day's events first, so an overlapping run can't send twice.
      const { data: claimed } = await admin
        .from('events')
        .update({ contact_list_sent_at: now.toISOString() })
        .in('id', g.eventIds)
        .is('contact_list_sent_at', null)
        .select('id')
      if ((claimed?.length ?? 0) < g.eventIds.length) continue

      const csv = contactCsv(people)
      const filename = contactCsvFilename(venue, g.date)
      const detailsHtml = contactListHtml(people)
      const detailsText = contactListText(people)
      const { allowed } = await filterSuppressed(addresses)
      let emailed = 0
      for (const to of allowed) {
        const unsubscribe = unsubscribeUrl(to)
        const { html, text } = renderNotificationEmail({
          heading: 'Thanks for playing yesterday!',
          subject: CONTACT_LIST_SUBJECT,
          body: CONTACT_LIST_MESSAGE,
          detailsHtml,
          detailsText,
          ctaUrl: absoluteUrl('/calendar'),
          ctaLabel: 'Book your next round',
          logoUrl: assetUrl(LOGO_PATH),
          preheader: CONTACT_LIST_MESSAGE,
          settingsUrl: absoluteUrl('/more/settings'),
          unsubscribeUrl: unsubscribe,
        })
        const result = await sendEmail({
          to: [to],
          subject: CONTACT_LIST_SUBJECT,
          html,
          text,
          headers: listUnsubscribeHeaders(unsubscribe),
          attachments: [{ filename, content: csv, contentType: 'text/csv' }],
        })
        emailed += result.sent
        failed += result.failed
      }
      sent += emailed
      report.push({ venue, date: g.date, players, emailed })
    }
  } catch (err) {
    logger.error('event-contact-lists failed', { action: 'cron.event_contact_lists', errorMessage: String(err) })
    return NextResponse.json({ error: 'Failed', sent }, { status: 500 })
  }

  logger.info('event-contact-lists complete', {
    action: 'cron.event_contact_lists',
    metadata: { groups: groups.length, sent, failed, dry },
  })
  return NextResponse.json({ ok: true, dry, groups: report, sent, failed })
}
