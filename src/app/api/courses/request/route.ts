export const dynamic = 'force-dynamic'

// POST /api/courses/request — a member proposes a golf club that isn't yet on
// LinkUp. The club is created as a `pending` course (see requestPendingCourse)
// and lands in the admin golf-events "Pending" queue for an admin to set up and
// approve into a live, bookable course.
//
// Asked by the Host's events screen (Add a club) and by Become a Host, through
// the same fields (NewClubFields). Neither submits a proposed club as part of
// its own payload: they propose it here first, which is why the application
// validator can insist on a real course id. No dates come with it: the host
// posts events once the club is approved (Greg, 2026-11-30). Admins are told of
// a club nobody had asked for yet.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { validateProposedClub } from '@/lib/validation'
import { requestPendingCourse } from '@/lib/courses/request-course'
import { parsePaymentOptions } from '@/lib/bookings/payment-options'
import { notifyAdmins } from '@/lib/notify'
import { NotificationTemplates } from '@/lib/push'
import { memberNames } from '@/lib/events/manage'
import { logger } from '@/lib/logger'
import type { AuthContext } from '@/lib/auth/types'

export const POST = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const body = (await req.json().catch(() => ({}))) as {
    name?: string
    website?: string
    payment_options?: unknown
  }

  // One rule for every caller, so the same club proposed from the event form and
  // from the application can't come out different. The website stays optional: an
  // admin reviews each of these by hand, and refusing the club outright over a
  // URL the host may not have to hand loses more than it saves.
  const { valid, errors } = validateProposedClub(body)
  if (!valid) return NextResponse.json({ error: errors[0] }, { status: 400 })

  const website = typeof body.website === 'string' && body.website.trim() ? body.website.trim() : null

  // Optional — Add a club sends how members will pay there. If
  // sent it has to be a real set, since it's written onto the course.
  const paymentOptions = body.payment_options === undefined ? null : parsePaymentOptions(body.payment_options)
  if (body.payment_options !== undefined && !paymentOptions) {
    return NextResponse.json({ error: 'Choose at least one payment option.' }, { status: 400 })
  }

  const admin = createAdminClient()
  const result = await requestPendingCourse({
    admin,
    name: (body.name ?? '').trim(),
    website,
    requestedBy: ctx.memberId,
    paymentOptions,
  })

  if (result.error || !result.course) {
    return NextResponse.json({ error: result.error ?? 'Could not add the club.' }, { status: result.status ?? 500 })
  }

  // A host who proposes a club is proposing somewhere to host, so grant them
  // the venue. Without this the club they just added isn't in their own venue
  // list once it's approved. The course itself is
  // still pending, so this grants nothing an admin hasn't yet approved: it's
  // the same grant course approval already makes for hosts with events there.
  // Best-effort — the club is requested either way.
  let grantedVenue = false
  try {
    const { data: host } = await admin
      .from('hosts')
      .select('id')
      .eq('member_id', ctx.memberId)
      .eq('status', 'active')
      .maybeSingle()
    if (host) {
      const { error: grantError } = await admin
        .from('host_venues')
        .upsert({ host_id: host.id, course_id: result.course.id }, {
          onConflict: 'host_id,course_id',
          ignoreDuplicates: true,
        })
      grantedVenue = !grantError
    }
  } catch (err) {
    logger.warn('Host venue grant failed for requested course', {
      action: 'course.requested.grant_failed',
      userId: ctx.userId,
      metadata: { course_id: result.course.id, error: String(err) },
    })
  }

  if (!result.alreadyRequested) {
    const name = (await memberNames(admin, [ctx.memberId])).get(ctx.memberId) ?? 'A member'
    void notifyAdmins(NotificationTemplates.venueProposedForAdmins(name, result.course.name)).catch(() => {})
  }

  logger.info('Course requested by member', {
    action: 'course.requested',
    userId: ctx.userId,
    metadata: {
      course_id: result.course.id,
      reused: !!result.alreadyRequested,
      granted_venue: grantedVenue,
    },
  })

  return NextResponse.json(
    { course: result.course, alreadyRequested: !!result.alreadyRequested },
    { status: result.alreadyRequested ? 200 : 201 },
  )
})
