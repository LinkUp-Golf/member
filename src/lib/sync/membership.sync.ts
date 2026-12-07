// Upserts course_memberships rows derived from GHL tags.
// Owns the course_memberships table only.

import { logger } from '@/lib/logger'
import { COURSE_TAG_MAP, courseTagsHeld } from '@/lib/ghl/tags'
import type { SyncContext } from './types'

export async function syncCourseMemberships(params: {
  userId: string
  tags: string[]
  homeCourseId: string
  ctx: SyncContext
}): Promise<void> {
  const { userId, tags, homeCourseId, ctx } = params
  const log = logger.child({ requestId: ctx.requestId, userId, action: 'membership_sync' })

  const activeTags = courseTagsHeld(tags)

  if (activeTags.length === 0) {
    // A community membership tag (member-active-oc) names no course: the home
    // course came from the community's venues, so record that one.
    const { error } = await ctx.supabase
      .from('course_memberships')
      .upsert(
        { member_id: userId, course_id: homeCourseId, access_type: 'home', status: 'active' },
        { onConflict: 'member_id,course_id,access_type' }
      )
    if (error) log.error('Course membership upsert failed', { errorMessage: error.message, metadata: { homeCourseId } })
    return
  }

  for (const tag of activeTags) {
    const courseSlug = COURSE_TAG_MAP[tag]

    const { data: course } = await ctx.supabase
      .from('courses')
      .select('id')
      .eq('slug', courseSlug)
      .single()

    if (!course) {
      log.warn('Course not found for tag', { metadata: { tag, courseSlug } })
      continue
    }

    const { error } = await ctx.supabase
      .from('course_memberships')
      .upsert(
        {
          member_id: userId,
          course_id: course.id,
          access_type: course.id === homeCourseId ? 'home' : 'guest',
          status: 'active',
        },
        { onConflict: 'member_id,course_id,access_type' }
      )

    if (error) {
      log.error('Course membership upsert failed', {
        errorMessage: error.message,
        metadata: { tag, courseSlug },
      })
    }
  }

  log.debug('Course memberships synced', { metadata: { activeTags } })
}
