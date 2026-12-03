export const dynamic = 'force-dynamic'

// Email all players on a day (Greg, 2026-12-03): Admin → Calendar's button on
// a date heading, for a rain delay, a course closure, a tee time change.
//
// GET  /api/calendar/manage/day-email?date=YYYY-MM-DD[&course_id=]
//   → who it would go to: the day's events, the players (each event's host and
//     everyone signed up, late requests included), the waitlist, named guests.
// POST /api/calendar/manage/day-email
//   { date, course_ids?, subject, message, include_waitlist?, push?, copy_me? }
//   Sends it: one email each in the usual template (past the suppression list),
//   and a push too when `push`. `copy_me` emails the admin the same message;
//   greg@linkup.golf (DAY_EMAIL_ALWAYS_COPY) is sent it every time.
//   The audience is worked out again here, not taken from the browser.
//
// Admins only. Rules and drafts: src/lib/events/day-email.ts.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { resolveRecipients, sendNotificationEmail } from '@/lib/email/send'
import { emailEnabled } from '@/lib/email/client'
import { sendPushToMembers } from '@/lib/push'
import { logger } from '@/lib/logger'
import { nameOrEmail } from '@/lib/utils'
import { validateUUID } from '@/lib/validation'
import {
  dayEmailAddresses,
  dayEmailAudience,
  dayEmailProblem,
  dayEvents,
  pushBody,
  type DayEmailEvent,
  type DayEmailRegistration,
} from '@/lib/events/day-email'
import type { AuthContext } from '@/lib/auth/types'

const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)

async function loadDay(date: string, courseIds: string[]) {
  const admin = createAdminClient()
  const { data: rows, error } = await admin
    .from('events')
    .select('id, course_id, event_date, tee_time, actual_tee_time, host_member_id, status')
    .eq('event_date', date)
    .neq('status', 'cancelled')
    .order('tee_time')
  if (error) throw new Error(error.message)
  const events = dayEvents((rows ?? []) as DayEmailEvent[], date, courseIds)
  if (events.length === 0) return { admin, events, regs: [] as DayEmailRegistration[], venues: new Map<string, string>() }
  const [{ data: regs, error: regError }, { data: courses }] = await Promise.all([
    admin.from('event_registrations').select('event_id, member_id, status, guest_names').in('event_id', events.map(e => e.id)).in('status', ['joined', 'waitlisted']),
    admin.from('courses').select('id, name').in('id', [...new Set(events.map(e => e.course_id))]),
  ])
  if (regError) throw new Error(regError.message)
  return {
    admin,
    events,
    regs: (regs ?? []) as DayEmailRegistration[],
    venues: new Map((courses ?? []).map(c => [c.id as string, c.name as string])),
  }
}

export const GET = withAdminAuth(async (req: NextRequest) => {
  const date = req.nextUrl.searchParams.get('date')
  const courseId = req.nextUrl.searchParams.get('course_id')
  if (!isDate(date)) return NextResponse.json({ error: 'Pick a date.' }, { status: 400 })
  if (courseId && !validateUUID(courseId, 'course_id').valid) return NextResponse.json({ error: 'Unknown venue' }, { status: 400 })

  try {
    const { admin, events, regs, venues } = await loadDay(date, courseId ? [courseId] : [])
    const all = dayEmailAudience(events, regs, true)
    const { data: members } = all.memberIds.length
      ? await admin.from('members').select('id, first_name, last_name, email').in('id', all.memberIds)
      : { data: [] }
    const waiting = new Set(all.waitlistedIds)
    const people = (members ?? [])
      .map(m => ({
        id: m.id as string,
        name: nameOrEmail(`${m.first_name ?? ''} ${m.last_name ?? ''}`, m.email as string) || 'Member',
        has_email: !!m.email,
        waitlisted: waiting.has(m.id as string),
      }))
      .sort((a, b) => Number(a.waitlisted) - Number(b.waitlisted) || a.name.localeCompare(b.name))
    return NextResponse.json({
      date,
      email_on: emailEnabled(),
      events: events.map(e => ({
        id: e.id,
        course_id: e.course_id,
        venue_name: venues.get(e.course_id) ?? 'Venue',
        tee_time: e.actual_tee_time ?? e.tee_time,
      })),
      people,
      guest_names: all.guestNames,
    })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not load the day' }, { status: 500 })
  }
})

export const POST = withAdminAuth(async (req: NextRequest, ctx: AuthContext) => {
  const body = await req.json().catch(() => ({}))
  const date = body.date
  const courseIds: string[] = Array.isArray(body.course_ids) ? body.course_ids.filter((v: unknown): v is string => typeof v === 'string') : []
  const subject = typeof body.subject === 'string' ? body.subject.trim() : ''
  const message = typeof body.message === 'string' ? body.message.replace(/\r\n/g, '\n').trim() : ''
  if (!isDate(date)) return NextResponse.json({ error: 'Pick a date.' }, { status: 400 })
  if (courseIds.some(id => !validateUUID(id, 'course_id').valid)) return NextResponse.json({ error: 'Unknown venue' }, { status: 400 })
  const problem = dayEmailProblem(subject, message)
  if (problem) return NextResponse.json({ error: problem }, { status: 400 })
  if (!emailEnabled()) return NextResponse.json({ error: 'Email is switched off on this deployment (no RESEND_API_KEY).' }, { status: 503 })

  let audience
  try {
    const { events, regs } = await loadDay(date, courseIds)
    if (events.length === 0) return NextResponse.json({ error: 'There are no events that day.' }, { status: 404 })
    audience = dayEmailAudience(events, regs, body.include_waitlist === true)
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not load the day' }, { status: 500 })
  }
  if (audience.memberIds.length === 0) return NextResponse.json({ error: 'Nobody is signed up that day.' }, { status: 400 })

  const payload = {
    title: subject,
    subject,
    body: message,
    url: '/calendar',
    cta: 'Open the calendar',
    tag: `day-email-${date}`,
  }
  const recipients = await resolveRecipients(body.copy_me === true ? [...audience.memberIds, ctx.memberId] : audience.memberIds)
  const emailTo = dayEmailAddresses(recipients.map(r => r.email))
  const [email, push] = await Promise.all([
    sendNotificationEmail(emailTo, payload),
    body.push === true
      ? sendPushToMembers(audience.memberIds, { ...payload, body: pushBody(message) }).catch(() => ({ sent: 0, failed: 0 }))
      : Promise.resolve({ sent: 0, failed: 0 }),
  ])

  logger.info('Day email sent to players', {
    action: 'calendar.day_email',
    metadata: { date, courseIds, players: audience.memberIds.length, emailSent: email.sent, emailFailed: email.failed, pushSent: push.sent, by: ctx.memberId },
  })
  return NextResponse.json({
    ok: true,
    players: audience.memberIds.length,
    emailed: email.sent,
    failed: email.failed,
    pushed: push.sent,
  })
})
