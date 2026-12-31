export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store' // else Supabase reads are cached for a year: nothing here calls cookies()
export const maxDuration = 300

// GET /api/cron/host-notes
// Every 15 minutes (vercel.json). The emails after a round (Greg, 2026-12-31):
//   1. The evening of a round on the community calendar, ask its host by email
//      what they learned about the people they played with. One email per host
//      per venue-day, claimed in host_note_requests before sending.
//   2. At the same time, ask every other player who the people they met should
//      be introduced to, and nothing else; a week after they name some, remind
//      them once (src/lib/player-introductions).
//   3. Retry replies that couldn't be read when they arrived.
// Rules: src/lib/host-notes/rules.ts.
//
// Only production writes to hosts. Any other deployment sends to the owner
// alone, marked [Test]. ?dry=1 reports without sending; ?now=<ISO> (with
// ?dry=1, or off production) runs as of another moment.

import { randomBytes } from 'crypto'
import { NextResponse, type NextRequest } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { OWNER_EMAIL } from '@/lib/auth/owner'
import { conciergeFrom } from '@/lib/concierge/from'
import { sendEmail } from '@/lib/email/client'
import { listUnsubscribeHeaders, unsubscribeUrl } from '@/lib/email/send'
import { filterSuppressed } from '@/lib/email/suppression'
import { contactGroups, personName, type ContactEvent, type ContactRegistration } from '@/lib/events/contact-list'
import { memberNames } from '@/lib/events/manage'
import { effectiveTeeTime } from '@/lib/events/rules'
import { HOST_NOTES_SUBJECT, MAX_ATTEMPTS, hostNotesDue, hostNotesEmail, type NotePlayer } from '@/lib/host-notes/rules'
import { hostEmailHeld } from '@/lib/hosts/email-hold'
import { sortSavedReply, writesToHosts } from '@/lib/host-notes/store'
import { logger } from '@/lib/logger'
import { askPlayersForIntroductions, readIntroReply, sendIntroReminders } from '@/lib/player-introductions/store'

type EventRow = ContactEvent & { tee_time: string; actual_tee_time: string | null }

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET
  if (!secret || request.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  }

  const production = writesToHosts()
  const dry = request.nextUrl.searchParams.get('dry') === '1'
  const nowParam = request.nextUrl.searchParams.get('now')
  const now = nowParam && (dry || !production) && !Number.isNaN(Date.parse(nowParam)) ? new Date(nowParam) : new Date()
  const admin = createAdminClient()

  const day = (offset: number) => new Date(now.getTime() + offset * 864e5).toISOString().slice(0, 10)
  const { data: eventData, error } = await admin
    .from('events')
    .select('id, course_id, event_date, host_member_id, tee_time, actual_tee_time')
    .neq('status', 'cancelled')
    .gte('event_date', day(-1))
    .lte('event_date', day(0))
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const candidates = (eventData ?? []) as EventRow[]

  const courseIds = [...new Set(candidates.map(e => e.course_id))]
  const { data: courses, error: courseError } = courseIds.length
    ? await admin.from('courses').select('id, name, timezone').in('id', courseIds)
    : { data: [], error: null }
  if (courseError) return NextResponse.json({ error: courseError.message }, { status: 500 })
  const courseById = new Map((courses ?? []).map(c => [c.id as string, c as { id: string; name: string; timezone: string | null }]))

  // The day's rounds at a venue are one round: it's due once the last is over.
  const teeTimes = new Map<string, string[]>()
  const dayKey = (e: { course_id: string; event_date: string }) => `${e.course_id} ${e.event_date}`
  for (const e of candidates) teeTimes.set(dayKey(e), [...(teeTimes.get(dayKey(e)) ?? []), effectiveTeeTime(e)])
  const events = candidates.filter(e =>
    hostNotesDue(e.event_date, teeTimes.get(dayKey(e)) ?? [], courseById.get(e.course_id)?.timezone || AVIARA_TIMEZONE, now),
  )

  const report: { venue: string; date: string; host: string; players: number; result: string }[] = []
  const playerReport: { venue: string; date: string; player: string; people: number; result: string }[] = []
  if (events.length > 0) {
    const { data: regs, error: regError } = await admin
      .from('event_registrations')
      .select('event_id, member_id, status, awaiting_confirmation, guest_names, guests_requested')
      .in('event_id', events.map(e => e.id))
      .eq('status', 'joined')
    if (regError) return NextResponse.json({ error: regError.message }, { status: 500 })

    for (const group of contactGroups(events, (regs ?? []) as ContactRegistration[])) {
      const venue = courseById.get(group.courseId)?.name ?? 'LinkUp Golf'
      const hostIds = [
        ...new Set(events.filter(e => group.eventIds.includes(e.id)).map(e => e.host_member_id).filter((id): id is string => !!id)),
      ]
      const [names, { data: hosts, error: hostError }] = await Promise.all([
        memberNames(admin, group.memberIds),
        hostIds.length > 0
          ? admin.from('members').select('id, first_name, email').in('id', hostIds)
          : Promise.resolve({ data: [], error: null }),
      ])
      // Unreadable is not "nobody": leave it to the next run.
      if (hostError || names.size === 0) continue

      for (const host of (hosts ?? []) as { id: string; first_name: string | null; email: string | null }[]) {
        if (hostEmailHeld(host.email)) continue
        const players: NotePlayer[] = [
          ...group.memberIds.filter(id => id !== host.id && names.has(id)).map(id => ({ member_id: id, name: names.get(id) as string })),
          ...group.guestNames.map(name => ({ member_id: null, name })),
        ]
        const add = (result: string) => report.push({ venue, date: group.date, host: names.get(host.id) ?? '', players: players.length, result })
        if (players.length === 0) { add('nobody else played'); continue }
        const { allowed } = await filterSuppressed(host.email ? [host.email] : [])
        const address = production ? allowed[0] : OWNER_EMAIL
        if (!address) { add('no address we may email'); continue }
        if (dry) { add('would send'); continue }

        // The claim: one per host per venue-day, whatever runs overlap.
        const token = randomBytes(8).toString('hex')
        const { data: claimed, error: claimError } = await admin
          .from('host_note_requests')
          .insert({ token, course_id: group.courseId, event_date: group.date, host_member_id: host.id, players })
          .select('id')
          .single()
        if (claimError) {
          if (claimError.code !== '23505') {
            logger.error('Host notes email could not be recorded', { action: 'cron.host_notes', errorMessage: claimError.message })
            add('failed')
          }
          continue
        }
        const unsubscribe = unsubscribeUrl(address)
        const sent = await sendEmail({
          to: [address],
          from: conciergeFrom(),
          // The host's answer goes to info@, which is copied to the app.
          replyTo: [conciergeFrom()],
          subject: production ? HOST_NOTES_SUBJECT : `[Test] ${HOST_NOTES_SUBJECT}`,
          ...hostNotesEmail({ hostFirstName: personName(host.first_name), players, token, unsubscribeUrl: unsubscribe }),
          headers: listUnsubscribeHeaders(unsubscribe),
        })
        if (sent.sent === 0) await admin.from('host_note_requests').delete().eq('id', claimed.id as string)
        add(sent.sent > 0 ? 'sent' : 'failed')
      }

      const everyone: NotePlayer[] = [
        ...group.memberIds.filter(id => names.has(id)).map(id => ({ member_id: id, name: names.get(id) as string })),
        ...group.guestNames.map(name => ({ member_id: null, name })),
      ]
      const asked = await askPlayersForIntroductions(admin, { courseId: group.courseId, date: group.date, hostIds, players: everyone }, dry)
      playerReport.push(...asked.map(a => ({ venue, date: group.date, ...a })))
    }
  }

  // Replies still waiting to be sorted, left alone for a few minutes first so
  // one the webhook is working on isn't taken up twice.
  let retried = 0
  let reminders = 0
  if (!dry) {
    const { data: waiting } = await admin
      .from('host_note_replies')
      .select('id')
      .eq('status', 'pending')
      .lt('attempts', MAX_ATTEMPTS)
      .or(`last_attempt_at.is.null,last_attempt_at.lt.${new Date(Date.now() - 5 * 60_000).toISOString()}`)
      .order('created_at')
      .limit(5)
    for (const r of waiting ?? []) {
      try {
        await sortSavedReply(admin, r.id as string)
        retried++
      } catch (err) {
        logger.error('Host notes retry failed', { action: 'cron.host_notes', errorMessage: String(err) })
      }
    }
    const { data: unread } = await admin
      .from('player_intro_replies')
      .select('id')
      .eq('status', 'pending')
      .lt('attempts', MAX_ATTEMPTS)
      .or(`last_attempt_at.is.null,last_attempt_at.lt.${new Date(Date.now() - 5 * 60_000).toISOString()}`)
      .order('created_at')
      .limit(5)
    for (const r of unread ?? []) {
      try {
        await readIntroReply(admin, r.id as string)
        retried++
      } catch (err) {
        logger.error('Introductions retry failed', { action: 'cron.host_notes', errorMessage: String(err) })
      }
    }
    reminders = await sendIntroReminders(admin, AVIARA_TIMEZONE, now)
  }

  return NextResponse.json({ ok: true, dry, emails: report, players: playerReport, reminders, retried })
}
