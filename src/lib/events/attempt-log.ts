// Writes one activity row for a join, claim or cancel on the community
// calendar, however it ended (rules in ./attempts). Fire-and-forget like
// logActivity: every caller `void`s it, and it never throws.
//
// Server-only.

import { createAdminClient } from '@/lib/supabase-server'
import { logActivity } from '@/lib/activity/log'
import { logger } from '@/lib/logger'
import {
  attemptActivity,
  attemptLabel,
  type AttemptEvent,
  type AttemptOutcome,
  type EventAttemptAction,
} from './attempts'

export async function recordEventAttempt(input: {
  memberId: string
  eventId: string
  action: EventAttemptAction
  outcome: AttemptOutcome
  /** The refusal's code (the route's error code, or withAuth's). */
  code?: string
  courseId?: string | null
}): Promise<void> {
  try {
    const admin = createAdminClient()
    const { data: row } = await admin
      .from('events')
      .select('course_id, event_date, tee_time, actual_tee_time')
      .eq('id', input.eventId)
      .maybeSingle()
    const { data: course } = row
      ? await admin.from('courses').select('name').eq('id', row.course_id as string).maybeSingle()
      : { data: null }
    const event: AttemptEvent | null = row
      ? {
          venue: (course?.name as string | undefined) ?? null,
          event_date: row.event_date as string,
          tee_time: ((row.actual_tee_time as string | null) || row.tee_time) as string,
        }
      : null

    await logActivity({
      memberId: input.memberId,
      action: attemptActivity(input.action, input.outcome),
      courseId: input.courseId ?? null,
      targetId: input.eventId,
      targetLabel: attemptLabel(event, input.action, input.outcome),
      path: `/api/calendar/${input.eventId}/${input.action}`,
      metadata: {
        attempt: input.action,
        ok: input.outcome.ok,
        ...(input.outcome.ok
          ? { status: input.outcome.status, late: !!input.outcome.late }
          : { reason: input.outcome.reason, code: input.code ?? null }),
      },
    })
  } catch (err) {
    logger.warn('Calendar attempt not recorded', {
      action: 'events.attempt_log',
      errorMessage: err instanceof Error ? err.message : String(err),
      metadata: { event_id: input.eventId, attempt: input.action },
    })
  }
}
