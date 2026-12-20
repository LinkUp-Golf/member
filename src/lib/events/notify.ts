// Sends the community calendar's notices (push + email through notify*). Every
// call is void-ed by its caller: a notice failing must never fail the join,
// cancel or edit that produced it.

import type { createAdminClient } from '@/lib/supabase-server'
import { kept, notifyAdmins, notifyMember, notifyMembers } from '@/lib/notify'
import { NotificationTemplates, sendPushToMembers } from '@/lib/push'
import { logger } from '@/lib/logger'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { calendarLive } from '@/lib/calendar/live'
import { keptOutByHost } from '@/lib/hosts/restrictions-store'
import { announcesEvents, postedWords, type PostedEvent } from './announce'
import { changeLines, noticeDate, noticeTime } from './notices'
import { isSyncedVenue, memberNames } from './manage'
import { syncIsEntering } from '@/lib/tee-sheet/sync'
import { missingContactFields, personName } from './contact-list'
import { roundCalendarEntry, type CalendarEntry } from '@/lib/email/calendar'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { approvedGuests, requestedGuests } from './guests'
import { effectiveTeeTime, totalSlots, LATE_REQUEST_MESSAGE, type EventChange, type EventRow } from './rules'

type AdminClient = ReturnType<typeof createAdminClient>

async function describe(admin: AdminClient, event: Pick<EventRow, 'course_id' | 'event_date' | 'tee_time' | 'actual_tee_time'>) {
  const { data } = await admin.from('courses').select('name').eq('id', event.course_id).maybeSingle()
  return {
    venue: (data?.name as string) ?? 'the course',
    date: noticeDate(event.event_date),
    time: noticeTime(effectiveTeeTime(event)),
  }
}

async function signedUp(admin: AdminClient, eventId: string, statuses: string[]): Promise<string[]> {
  const { data } = await admin.from('event_registrations').select('member_id').eq('event_id', eventId).in('status', statuses)
  return (data ?? []).map(r => r.member_id as string)
}

function logFailure(action: string, eventId: string, err: unknown) {
  logger.error('events: notice failed', {
    action: `events.notify.${action}`,
    metadata: { event_id: eventId },
    errorMessage: err instanceof Error ? err.message : String(err),
  })
}

/**
 * Runs one notice: never throws, and holds the request open until it has gone.
 * kept() has to be told before the first await. The notify* calls tell it too,
 * but only after the venue and names are read, by when Vercel may have frozen
 * the function and the notice is lost with no error.
 */
function run(action: string, eventId: string, work: () => Promise<void>): Promise<void> {
  return kept(work().catch(err => logFailure(action, eventId, err)))
}

/**
 * Tells the admins when a player who just signed up is missing anything the
 * day-after contact list shows, so it can be added before it goes out.
 */
async function alertMissingContact(admin: AdminClient, memberId: string, d: { venue: string; date: string }) {
  // member_profiles is keyed by the member's id in `id` (no member_id column).
  const [{ data: m, error: mErr }, { data: p, error: pErr }] = await Promise.all([
    admin.from('members').select('first_name, last_name, email, contact_list_excluded').eq('id', memberId).maybeSingle(),
    admin.from('member_profiles').select('business_name, role_title, linkedin_url').eq('id', memberId).maybeSingle(),
  ])
  // Unreadable is not missing: say nothing rather than raise a false alarm.
  if (mErr || pErr) {
    logger.warn('events: contact details not checked', { action: 'events.notify.contact_check', metadata: { member_id: memberId }, errorMessage: (mErr ?? pErr)?.message })
    return
  }
  // Not on the list, so nothing of theirs needs adding.
  if (!m || m.contact_list_excluded) return
  const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '')
  const missing = missingContactFields({
    memberId,
    firstName: personName(m.first_name as string),
    lastName: personName(m.last_name as string),
    title: text(p?.role_title),
    organization: text(p?.business_name),
    linkedin: text(p?.linkedin_url),
    email: text(m.email),
  })
  if (!missing.length) return
  const name = `${personName(m.first_name as string)} ${personName(m.last_name as string)}`.trim() || text(m.email) || 'A member'
  await notifyAdmins(NotificationTemplates.playerContactMissingForAdmins(name, d.venue, d.date, missing))
}

/** The event as a calendar entry, for the "Add to your calendar" links on a member's email. */
async function eventCalendar(
  admin: AdminClient,
  event: Pick<EventRow, 'id' | 'course_id' | 'event_date' | 'tee_time' | 'actual_tee_time'>,
  venue: string,
): Promise<CalendarEntry | undefined> {
  const teeTime = effectiveTeeTime(event)
  if (!teeTime) return undefined
  const { data } = await admin.from('courses').select('timezone, address, city, meeting_duration_mins').eq('id', event.course_id).maybeSingle()
  return roundCalendarEntry({
    uid: `event-${event.id}`,
    venue,
    date: event.event_date,
    teeTime,
    timezone: (data?.timezone as string) || AVIARA_TIMEZONE,
    address: (data?.address as string) || (data?.city as string) || null,
    durationMins: data?.meeting_duration_mins as number | null,
  })
}

/**
 * To every member: what was just posted at a venue, as one push and no email
 * (rules and why: ./announce). Nothing goes out for Aviara, for a community
 * members can't see yet, or before the calendar is live.
 */
export function noticePosted(admin: AdminClient, events: readonly PostedEvent[]): Promise<void> {
  const first = events[0]
  if (!first) return Promise.resolve()
  return run('posted', first.id, async () => {
    if (!(await calendarLive())) return
    const { data: venue, error } = await admin
      .from('courses')
      .select('name, timezone, booking_window_days, tee_sheet_synced, community:communities!courses_community_id_fkey(active)')
      .eq('id', first.course_id)
      .single()
    if (error) throw new Error(error.message)
    const community = venue.community as unknown as { active: boolean } | { active: boolean }[] | null
    if (!announcesEvents(venue) || (Array.isArray(community) ? community[0] : community)?.active === false) return

    const hostId = first.host_member_id
    const words = postedWords(events, {
      venue: venue.name as string,
      hostName: hostId ? (await memberNames(admin, [hostId])).get(hostId) ?? null : null,
      today: todayAtVenue((venue.timezone as string | null) || AVIARA_TIMEZONE),
      bookingWindowDays: (venue.booking_window_days as number | null) ?? 60,
    })
    if (!words) return

    const members: string[] = []
    for (let from = 0; ; from += 1000) {
      const { data, error: membersError } = await admin
        .from('members').select('id').eq('membership_status', 'active').order('id').range(from, from + 999)
      if (membersError) throw new Error(membersError.message)
      members.push(...(data ?? []).map(m => m.id as string))
      if ((data ?? []).length < 1000) break
    }
    const keptOut = hostId ? await keptOutByHost(admin, hostId, members) : new Set<string>()
    const recipients = members.filter(id => id !== hostId && !keptOut.has(id))

    const payload = NotificationTemplates.eventsPosted(words, first.id)
    let sent = 0
    let failed = 0
    // A hundred at a time: the ids travel in the query's address.
    for (let i = 0; i < recipients.length; i += 100) {
      const result = await sendPushToMembers(recipients.slice(i, i + 100), payload)
      sent += result.sent
      failed += result.failed
    }
    logger.info('events: posting announced', {
      action: 'events.notify.posted',
      metadata: { event_id: first.id, events: events.length, members: recipients.length, sent, failed },
    })
  })
}

/** To the member who just joined: tentative (grey) or confirmed (blue). Not for the waitlist. */
export function noticeJoined(admin: AdminClient, event: EventRow, memberId: string): Promise<void> {
  return run('joined', event.id, async () => {
    const d = await describe(admin, event)
    await Promise.all([
      notifyMember(memberId, {
        ...NotificationTemplates.eventJoined(d.venue, d.date, d.time, event.confirmed_with_course),
        calendar: await eventCalendar(admin, event, d.venue),
      }),
      alertMissingContact(admin, memberId, d),
    ])
  })
}

/**
 * A late request (less than 72 hours out): the member is told it's tentative
 * in Greg's words, and the admins that there's one to confirm.
 */
export function noticeLateRequest(admin: AdminClient, event: EventRow, memberId: string): Promise<void> {
  return run('late_request', event.id, async () => {
    const d = await describe(admin, event)
    const names = await memberNames(admin, [memberId])
    await Promise.all([
      notifyMember(memberId, NotificationTemplates.eventLateRequest(d.venue, d.date, d.time, LATE_REQUEST_MESSAGE)),
      notifyAdmins(NotificationTemplates.eventLateRequestForAdmins(names.get(memberId) ?? 'A member', d.venue, d.date, d.time)),
      alertMissingContact(admin, memberId, d),
    ])
  })
}

/** The admin's answer to a late request, to the member who made it. */
export function noticeRequestAnswered(
  admin: AdminClient,
  event: EventRow,
  memberId: string,
  decision: 'confirm' | 'decline',
): Promise<void> {
  return run(`request_${decision}`, event.id, async () => {
    const d = await describe(admin, event)
    await notifyMember(
      memberId,
      decision === 'confirm'
        ? { ...NotificationTemplates.eventRequestConfirmed(d.venue, d.date, d.time), calendar: await eventCalendar(admin, event, d.venue) }
        : NotificationTemplates.eventRequestDeclined(d.venue, d.date, d.time),
    )
  })
}

/**
 * Guests past the limit: the member is told they're tentative, and
 * the event's host and the admins that there's an answer to give.
 */
export function noticeGuestsRequested(admin: AdminClient, event: EventRow, registrationId: string, note = ''): Promise<void> {
  return run('guests_requested', event.id, async () => {
    const [d, { data: reg }] = await Promise.all([
      describe(admin, event),
      admin.from('event_registrations').select('member_id, guest_names, guests_requested').eq('id', registrationId).maybeSingle(),
    ])
    const guests = reg ? requestedGuests(reg) : []
    if (!reg || !guests.length) return
    const name = (await memberNames(admin, [reg.member_id])).get(reg.member_id) ?? 'A member'
    const host = event.host_member_id
    const ask = (forHost: boolean) => NotificationTemplates.eventGuestsToApprove(name, guests, d.venue, d.date, d.time, registrationId, forHost, note)
    await Promise.all([
      notifyMember(reg.member_id, NotificationTemplates.eventGuestsRequested(guests, d.venue, d.date, d.time)),
      notifyAdmins(ask(false)),
      ...(host && !(await isAdmin(admin, host)) ? [notifyMember(host, ask(true))] : []),
    ])
  })
}

/** The answer about those guests, to the member who asked. */
export function noticeGuestsAnswered(
  admin: AdminClient,
  event: EventRow,
  memberId: string,
  guests: string[],
  decision: 'confirm' | 'decline',
): Promise<void> {
  return run(`guests_${decision}`, event.id, async () => {
    const d = await describe(admin, event)
    await notifyMember(memberId, NotificationTemplates.eventGuestsAnswered(decision, guests, d.venue, d.date, d.time))
  })
}

/** To everyone waiting, at once, when slots open. */
export function noticeSlotOpen(admin: AdminClient, event: EventRow, open: number): Promise<void> {
  return run('slot_open', event.id, async () => {
    if (open <= 0) return
    const waiting = await signedUp(admin, event.id, ['waitlisted'])
    if (!waiting.length) return
    const d = await describe(admin, event)
    await notifyMembers(waiting, NotificationTemplates.eventSlotOpen(d.venue, d.date, d.time, open))
  })
}

/**
 * After an edit: the confirmation notice (with any changes called out) when
 * it was just confirmed, else a change notice when something members see
 * changed. To everyone signed up, the waitlist included.
 */
export function noticeEdited(
  admin: AdminClient,
  after: EventRow,
  changes: readonly EventChange[],
  justConfirmed: boolean,
): Promise<void> {
  return run('edited', after.id, async () => {
    const hostIds = changes.filter(c => c.field === 'host' && c.to).map(c => String(c.to))
    const names = await memberNames(admin, hostIds)
    const venueChange = changes.find(c => c.field === 'venue')
    const d = await describe(admin, after)
    const lines = changeLines(changes, {
      venue: venueChange ? () => d.venue : undefined,
      host: id => (id ? names.get(id) ?? 'someone else' : 'nobody'),
    })
    if (!justConfirmed && lines.length === 0) return
    const recipients = await signedUp(admin, after.id, ['joined', 'waitlisted'])
    if (!recipients.length) return
    await notifyMembers(
      recipients,
      justConfirmed
        ? NotificationTemplates.eventConfirmed(d.venue, d.date, d.time, lines)
        : NotificationTemplates.eventChanged(d.venue, d.date, d.time, lines),
    )
  })
}

/** To everyone signed up when the event is cancelled. */
export function noticeCancelled(admin: AdminClient, event: EventRow): Promise<void> {
  return run('cancelled', event.id, async () => {
    const recipients = await signedUp(admin, event.id, ['joined', 'waitlisted'])
    if (!recipients.length) return
    const d = await describe(admin, event)
    await notifyMembers(recipients, NotificationTemplates.eventCancelled(d.venue, d.date, d.time))
  })
}

/**
 * A member took a slot, or gave one up, so the club's tee sheet has to change:
 * the club only knows what somebody enters there (Greg, 2026-11-29, after two
 * sign-ups were missed).
 *
 *   * The admins hear of every one, at every venue. While the tee sheet sync is
 *     making a synced venue's entries (courses.tee_sheet_synced: Aviara), its
 *     copy doesn't ask them to.
 *   * Away from a synced venue the event's host hears too, since they make
 *     their own booking with the club. At Aviara Greg makes the entries whoever
 *     hosts, so the host isn't told.
 *
 * A late request ('pending') goes to the host only: the admins have
 * noticeLateRequest. So does a change an admin made (`byMemberId`), which the
 * admin already knows about.
 */
export function noticeRosterChanged(
  admin: AdminClient,
  event: EventRow,
  registrationId: string,
  change: 'joined' | 'cancelled' | 'pending',
  byMemberId?: string,
): Promise<void> {
  return run(`roster_${change}`, event.id, async () => {
    const [d, { data: reg }, { data: joined }, synced] = await Promise.all([
      describe(admin, event),
      admin.from('event_registrations').select('member_id, guest_names, guests_requested').eq('id', registrationId).maybeSingle(),
      admin.from('event_registrations').select('member_id, guest_names, guests_requested, awaiting_confirmation').eq('event_id', event.id).eq('status', 'joined').order('joined_at'),
      // Unreadable = not synced, so the host is told too rather than nobody.
      isSyncedVenue(admin, event.course_id).catch(() => false),
    ])
    const playing = (joined ?? []).filter(r => r.member_id !== event.host_member_id)
    const ids = [reg?.member_id, event.host_member_id, ...playing.map(r => r.member_id)].filter(Boolean) as string[]
    const names = await memberNames(admin, [...new Set(ids)])
    const name = (id: string) => names.get(id) ?? 'Member'
    const host = synced ? null : event.host_member_id
    const details = {
      memberName: reg ? name(reg.member_id) : 'A member',
      // A guest still to be approved isn't for the club's sheet yet.
      guestNames: reg ? approvedGuests(reg) : [],
      courseName: d.venue,
      date: d.date,
      time: d.time,
      players: [
        ...(event.host_member_id ? [`${name(event.host_member_id)} (host)`] : []),
        ...playing.flatMap(r => [
          r.awaiting_confirmation ? `${name(r.member_id)} (tentative)` : name(r.member_id),
          ...approvedGuests(r).map(g => `${g} (guest)`),
          ...requestedGuests(r).map(g => `${g} (guest, to be approved)`),
        ]),
      ],
      slots: totalSlots(event),
      key: registrationId,
    }

    const sends: Promise<unknown>[] = []
    if (change !== 'pending' && !byMemberId) {
      sends.push(notifyAdmins(NotificationTemplates.eventRosterChangedForAdmins(change, {
        ...details,
        hostName: host ? name(host) : null,
        atSyncedVenue: synced,
        autoEntered: synced && await oneFoursomeThatDay(admin, event) && await syncIsEntering(admin, event.course_id),
      })))
    }
    if (host && host !== byMemberId && !(await isAdmin(admin, host))) {
      sends.push(notifyMember(host, NotificationTemplates.eventRosterChangedForHost(change, details)))
    }
    await Promise.all(sends)
  })
}

/** The sync enters only these days by itself. Unreadable = no. */
async function oneFoursomeThatDay(admin: AdminClient, event: EventRow): Promise<boolean> {
  const { data } = await admin.from('events').select('foursomes').eq('course_id', event.course_id).eq('event_date', event.event_date).eq('status', 'scheduled')
  return data?.length === 1 && data[0]?.foursomes === 1
}

/** A host who is an admin already gets the admins' copy. Unreadable = send both. */
async function isAdmin(admin: AdminClient, memberId: string): Promise<boolean> {
  const { data } = await admin.from('members').select('is_admin').eq('id', memberId).maybeSingle()
  return data?.is_admin === true
}
