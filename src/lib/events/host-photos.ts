// Loads a host's events with what their photo needs, for My Events, the upload
// route and the reminder. Server-only (service-role client). Rules:
// ./host-credit.ts.

import type { createAdminClient } from '@/lib/supabase-server'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { photoState, type PhotoState, type ProofStatus } from './host-credit'
import type { EventRow } from './rules'

type AdminClient = ReturnType<typeof createAdminClient>

export interface HostPhotoProof {
  id: string
  event_id: string
  image_url: string
  status: ProofStatus
  decline_reason: string | null
}

export interface HostPhotoRow {
  event: EventRow & { host_member_id: string; photo_reminder_sent?: boolean }
  venueName: string
  timezone: string
  proof: HostPhotoProof | null
  state: PhotoState
}

/**
 * The state of every given event that has a host. Throws when something can't
 * be read: a guess here would pay a credit twice or refuse one that's due.
 */
export async function loadPhotoRows(admin: AdminClient, events: readonly EventRow[], now: Date): Promise<HostPhotoRow[]> {
  const hosted = events.filter((e): e is EventRow & { host_member_id: string } => !!e.host_member_id)
  if (hosted.length === 0) return []
  const out: HostPhotoRow[] = []
  // Read here rather than with captainHosts, which takes a failed read as "no Captain".
  const { data: communities, error: communitiesError } = await admin.from('communities').select('captain_member_id, captain_venue_id')
  if (communitiesError) throw new Error(communitiesError.message)
  // In hundreds: the ids travel in the address of the request.
  for (let i = 0; i < hosted.length; i += 100) {
    const list = hosted.slice(i, i + 100)
    const ids = list.map(e => e.id)
    const [courses, regs, own, sameDay, old] = await Promise.all([
      admin.from('courses').select('id, name, timezone').in('id', [...new Set(list.map(e => e.course_id))]),
      admin.from('event_registrations').select('event_id, member_id').in('event_id', ids).eq('status', 'joined').eq('awaiting_confirmation', false),
      admin.from('event_host_proofs').select('id, event_id, image_url, status, decline_reason').in('event_id', ids),
      admin
        .from('event_host_proofs')
        .select('event_id, host_member_id, course_id, event_date')
        .in('host_member_id', [...new Set(list.map(e => e.host_member_id))])
        .in('event_date', [...new Set(list.map(e => e.event_date))])
        .in('status', ['pending', 'approved']),
      admin.from('hosted_events').select('event_id, status, proofs:hosted_event_proofs(id)').in('event_id', ids),
    ])
    const failed = [courses, regs, own, sameDay, old].find(r => r.error)
    if (failed?.error) throw new Error(failed.error.message)

    const courseById = new Map((courses.data ?? []).map(c => [c.id as string, c]))
    for (const event of list) {
      const course = courseById.get(event.course_id)
      const timezone = (course?.timezone as string | null) || AVIARA_TIMEZONE
      const proof = ((own.data ?? []) as HostPhotoProof[]).find(p => p.event_id === event.id) ?? null
      out.push({
        event,
        venueName: (course?.name as string | undefined) ?? 'your venue',
        timezone,
        proof,
        state: photoState({
          event,
          timezone,
          now,
          captainsOwn: (communities ?? []).some(c => c.captain_venue_id === event.course_id && c.captain_member_id === event.host_member_id),
          players: (regs.data ?? []).filter(r => r.event_id === event.id && r.member_id !== event.host_member_id).length,
          proof: proof?.status ?? null,
          sameDayProof: (sameDay.data ?? []).some(p =>
            p.event_id !== event.id && p.host_member_id === event.host_member_id && p.course_id === event.course_id && p.event_date === event.event_date),
          oldRoundProof: (old.data ?? []).some(r =>
            r.event_id === event.id && (r.status === 'credits_awarded' || ((r.proofs as unknown[] | null) ?? []).length > 0)),
        }),
      })
    }
  }
  return out
}
