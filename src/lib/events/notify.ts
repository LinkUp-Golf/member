// Sends the community calendar's notices (push + email through notify*). Every
// call is void-ed by its caller: a notice failing must never fail the join,
// cancel or edit that produced it.

import type { createAdminClient } from '@/lib/supabase-server'
import { notifyAdmins, notifyMember, notifyMembers } from '@/lib/notify'
import { NotificationTemplates } from '@/lib/push'
import { logger } from '@/lib/logger'
import { changeLines, noticeDate, noticeTime } from './notices'
import { memberNames } from './manage'
import { effectiveTeeTime, LATE_REQUEST_MESSAGE, type EventChange, type EventRow } from './rules'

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

/** To the member who just joined: tentative (grey) or confirmed (blue). Not for the waitlist. */
export async function noticeJoined(admin: AdminClient, event: EventRow, memberId: string): Promise<void> {
  try {
    const d = await describe(admin, event)
    await notifyMember(memberId, NotificationTemplates.eventJoined(d.venue, d.date, d.time, event.confirmed_with_course))
  } catch (err) { logFailure('joined', event.id, err) }
}

/**
 * A late request (less than 72 hours out): the member is told it's tentative
 * in Greg's words, and the admins that there's one to confirm.
 */
export async function noticeLateRequest(admin: AdminClient, event: EventRow, memberId: string): Promise<void> {
  try {
    const d = await describe(admin, event)
    const names = await memberNames(admin, [memberId])
    await Promise.all([
      notifyMember(memberId, NotificationTemplates.eventLateRequest(d.venue, d.date, d.time, LATE_REQUEST_MESSAGE)),
      notifyAdmins(NotificationTemplates.eventLateRequestForAdmins(names.get(memberId) ?? 'A member', d.venue, d.date, d.time)),
    ])
  } catch (err) { logFailure('late_request', event.id, err) }
}

/** The admin's answer to a late request, to the member who made it. */
export async function noticeRequestAnswered(
  admin: AdminClient,
  event: EventRow,
  memberId: string,
  decision: 'confirm' | 'decline',
): Promise<void> {
  try {
    const d = await describe(admin, event)
    await notifyMember(
      memberId,
      decision === 'confirm'
        ? NotificationTemplates.eventRequestConfirmed(d.venue, d.date, d.time)
        : NotificationTemplates.eventRequestDeclined(d.venue, d.date, d.time),
    )
  } catch (err) { logFailure(`request_${decision}`, event.id, err) }
}

/** To everyone waiting, at once, when slots open. */
export async function noticeSlotOpen(admin: AdminClient, event: EventRow, open: number): Promise<void> {
  if (open <= 0) return
  try {
    const waiting = await signedUp(admin, event.id, ['waitlisted'])
    if (!waiting.length) return
    const d = await describe(admin, event)
    await notifyMembers(waiting, NotificationTemplates.eventSlotOpen(d.venue, d.date, d.time, open))
  } catch (err) { logFailure('slot_open', event.id, err) }
}

/**
 * After an edit: the confirmation notice (with any changes called out) when
 * it was just confirmed, else a change notice when something members see
 * changed. To everyone signed up, the waitlist included.
 */
export async function noticeEdited(
  admin: AdminClient,
  after: EventRow,
  changes: readonly EventChange[],
  justConfirmed: boolean,
): Promise<void> {
  try {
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
  } catch (err) { logFailure('edited', after.id, err) }
}

/** To everyone signed up when the event is cancelled. */
export async function noticeCancelled(admin: AdminClient, event: EventRow): Promise<void> {
  try {
    const recipients = await signedUp(admin, event.id, ['joined', 'waitlisted'])
    if (!recipients.length) return
    const d = await describe(admin, event)
    await notifyMembers(recipients, NotificationTemplates.eventCancelled(d.venue, d.date, d.time))
  } catch (err) { logFailure('cancelled', event.id, err) }
}
