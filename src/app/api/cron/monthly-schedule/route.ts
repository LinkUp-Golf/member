export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store' // else Supabase reads are cached for a year (CLAUDE.md, gotcha 7)
export const maxDuration = 300

// GET /api/cron/monthly-schedule
// The 2nd of every month, 8 or 9 AM in San Diego (vercel.json; public in
// middleware, checks CRON_SECRET): every San Diego member is emailed the
// confirmed multi-foursome days at Aviara for the next 60 days (Greg,
// 2026-12-20). Rules and wording: src/lib/events/monthly-schedule.ts.
//
// Once a month: claimed in app_settings before sending, and given back if
// nothing could be sent, so the later runs that morning try again. A month
// with nothing to list sends nothing.
//
// Only production writes to members; anywhere else Greg alone gets it, marked
// [Test]. ?test=1 does the same on production, on any day. ?dry=1 reports
// without sending, and ?now=<ISO> runs as of another moment.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { logger } from '@/lib/logger'
import { BATCH_LIMIT, sendEmailBatch, type EmailMessage } from '@/lib/email/client'
import { filterSuppressed, normaliseAddress } from '@/lib/email/suppression'
import { renderNotificationEmail } from '@/lib/email/template'
import { absoluteUrl, assetUrl, listUnsubscribeHeaders, LOGO_PATH, unsubscribeUrl } from '@/lib/email/send'
import { DAY_EMAIL_ALWAYS_COPY } from '@/lib/events/day-email'
import {
  SCHEDULE_DAYS,
  SCHEDULE_MESSAGE,
  SCHEDULE_SEND_DAY,
  SCHEDULE_SUBJECT,
  scheduleDays,
  scheduleGreeting,
  scheduleTableHtml,
  scheduleTableText,
  type ScheduleDay,
  type ScheduleEvent,
  type ScheduleRegistration,
} from '@/lib/events/monthly-schedule'
import { visibleEvents } from '@/lib/hosts/restrictions'
import { loadViewerRestrictions } from '@/lib/hosts/restrictions-store'
import { holdsCommunityMembership } from '@/lib/members/directory'
import { isProductionApp } from '@/lib/venues/slot-release-notice'

const COMMUNITY_SLUG = 'san-diego'
/** Members whose host restrictions are read at once. */
const READ_AT_ONCE = 20

interface MemberRow {
  id: string
  first_name: string | null
  email: string | null
  is_admin: boolean | null
  ghl_tags: string[] | null
}

function messageFor(to: string, firstName: string | null, days: ScheduleDay[], test: boolean): EmailMessage {
  const unsubscribe = unsubscribeUrl(to)
  const { subject, html, text } = renderNotificationEmail({
    heading: scheduleGreeting(firstName),
    subject: `${test ? '[Test] ' : ''}${SCHEDULE_SUBJECT}`,
    body: SCHEDULE_MESSAGE,
    detailsHtml: scheduleTableHtml(days),
    detailsText: scheduleTableText(days),
    ctaUrl: absoluteUrl('/calendar'),
    ctaLabel: 'Sign up',
    logoUrl: assetUrl(LOGO_PATH),
    preheader: SCHEDULE_MESSAGE.split('\n')[0],
    settingsUrl: absoluteUrl('/more/settings'),
    unsubscribeUrl: unsubscribe,
  })
  return { to: [to], subject, html, text, headers: listUnsubscribeHeaders(unsubscribe) }
}

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  }

  const params = request.nextUrl.searchParams
  const dry = params.get('dry') === '1'
  const test = params.get('test') === '1' || !isProductionApp(process.env.NEXT_PUBLIC_APP_URL)
  const nowParam = params.get('now')
  const now = nowParam && !Number.isNaN(Date.parse(nowParam)) ? new Date(nowParam) : new Date()

  const fail = (what: string, message: string) => {
    logger.error(`monthly-schedule: ${what}`, { action: 'cron.monthly_schedule', errorMessage: message })
    return NextResponse.json({ error: message }, { status: 500 })
  }

  const admin = createAdminClient()
  const { data: community, error: communityError } = await admin
    .from('communities')
    .select('id, slug, membership_tag')
    .eq('slug', COMMUNITY_SLUG)
    .single()
  if (communityError) return fail('community unreadable', communityError.message)

  // Aviara by its tee-sheet setting: its name differs between databases.
  const { data: venue, error: venueError } = await admin
    .from('courses')
    .select('id, timezone')
    .eq('tee_sheet_synced', true)
    .eq('community_id', community.id)
    .single()
  if (venueError) return fail('Aviara not found', venueError.message)

  const today = todayAtVenue((venue.timezone as string | null) || AVIARA_TIMEZONE, now)
  if (!dry && !test && Number(today.slice(8)) !== SCHEDULE_SEND_DAY) {
    return NextResponse.json({ ok: true, sent: 0, skipped: 'not the send day' })
  }
  const until = new Date(Date.parse(`${today}T00:00:00Z`) + SCHEDULE_DAYS * 864e5).toISOString().slice(0, 10)

  const { data: eventData, error: eventsError } = await admin
    .from('events')
    .select('id, event_date, tee_time, actual_tee_time, foursomes, host_member_id, confirmed_with_course, status')
    .eq('course_id', venue.id)
    .eq('status', 'scheduled')
    .eq('confirmed_with_course', true)
    .gte('event_date', today)
    .lte('event_date', until)
  if (eventsError) return fail('events unreadable', eventsError.message)
  const allEvents = (eventData ?? []) as ScheduleEvent[]
  const listedDates = new Set(scheduleDays(allEvents, []).map(d => d.date))
  const events = allEvents.filter(e => listedDates.has(e.event_date))
  if (events.length === 0) {
    logger.warn('monthly-schedule: no confirmed multi-foursome days, nothing sent', { action: 'cron.monthly_schedule' })
    return NextResponse.json({ ok: true, sent: 0, skipped: 'no confirmed multi-foursome days' })
  }

  const [regs, members] = await Promise.all([
    admin
      .from('event_registrations')
      .select('event_id, member_id, guests, status')
      .in('event_id', events.map(e => e.id))
      .eq('status', 'joined'),
    admin.from('members').select('id, first_name, email, is_admin, ghl_tags').eq('membership_status', 'active'),
  ])
  if (regs.error) return fail('registrations unreadable', regs.error.message)
  if (members.error) return fail('members unreadable', members.error.message)
  const registrations = (regs.data ?? []) as ScheduleRegistration[]
  const days = scheduleDays(events, registrations)

  const everyone = ((members.data ?? []) as MemberRow[]).filter(
    m => m.email && holdsCommunityMembership(m, community.membership_tag as string | null, community.slug as string),
  )
  const { allowed, suppressed } = await filterSuppressed(everyone.map(m => m.email as string))
  const reachable = new Set(allowed.map(normaliseAddress))
  const recipients = everyone.filter(m => reachable.has(normaliseAddress(m.email)))
  const report = { dry, test, from: today, until, days, members: recipients.length, unsubscribed: suppressed.length }
  if (dry) return NextResponse.json({ ok: true, ...report, sent: 0 })

  if (test) {
    const copies = DAY_EMAIL_ALWAYS_COPY.map(to =>
      messageFor(to, everyone.find(m => normaliseAddress(m.email) === to)?.first_name ?? 'Greg', days, true))
    const result = await sendEmailBatch(copies)
    return NextResponse.json({ ok: true, ...report, ...result })
  }

  const claimKey = `monthly_schedule_email:${today.slice(0, 7)}`
  const { error: claimError } = await admin.from('app_settings').insert({ key: claimKey, value: { claimed_at: new Date().toISOString() } })
  if (claimError) {
    // 23505: the key is there, so an earlier run this month has it.
    if (claimError.code === '23505') return NextResponse.json({ ok: true, sent: 0, skipped: 'already sent this month' })
    return fail('could not be claimed', claimError.message)
  }

  let sent = 0
  let failed = 0
  let error: string | null = null
  try {
    // Each member's own table: a host may keep someone out of the events they
    // host, and such an event isn't on that member's calendar either.
    const messages: EmailMessage[] = []
    for (let i = 0; i < recipients.length; i += READ_AT_ONCE) {
      const built = await Promise.all(recipients.slice(i, i + READ_AT_ONCE).map(async m => {
        const viewer = await loadViewerRestrictions(admin, m.id, m.is_admin === true)
        const theirs = scheduleDays(visibleEvents(events, viewer), registrations)
        return theirs.length > 0 ? messageFor(m.email as string, m.first_name, theirs, false) : null
      }))
      messages.push(...built.filter((x): x is EmailMessage => x !== null))
    }
    for (let i = 0; i < messages.length; i += BATCH_LIMIT) {
      const result = await sendEmailBatch(messages.slice(i, i + BATCH_LIMIT))
      sent += result.sent
      failed += result.failed
    }
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
  }

  // Nothing went out: give the month back for the next run to try.
  if (sent === 0) await admin.from('app_settings').delete().eq('key', claimKey)
  if (error) return fail(`stopped after ${sent} sent`, error)

  logger[failed > 0 ? 'error' : 'info']('monthly-schedule complete', {
    action: 'cron.monthly_schedule',
    metadata: { days: days.length, sent, failed, unsubscribed: suppressed.length },
  })
  return NextResponse.json({ ok: failed === 0, ...report, sent, failed })
}
