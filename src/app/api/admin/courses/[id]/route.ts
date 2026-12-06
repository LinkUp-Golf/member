export const dynamic = 'force-dynamic'

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { createGHLCalendar, deleteGHLCalendar } from '@/lib/ghl/client'
import { validateTimezone, sanitiseText } from '@/lib/validation'
import { activeCourseIds, postAnnouncementToCourses } from '@/lib/announcements/fan-out'
import { APPROVABLE_STATUSES, canApproveEvent } from '@/lib/hosts/events'
import {
  describeRoundConflict,
  findRoundConflicts,
  loadOccupyingRounds,
  type ExistingRound,
} from '@/lib/hosts/schedule'
import { hostUserIdsForCourse } from '@/lib/hosts/provisioning'
import { openSpotsByDate } from '@/lib/bookings/availability'
import { NotificationTemplates } from '@/lib/push'
import { notifyMember } from '@/lib/notify'
import { MAX_PINNED_COURSES } from '@/lib/constants'
import { canTakePayment, coursePaymentOptions, parsePaymentOptions } from '@/lib/bookings/payment-options'
import { MAX_NON_MEMBER_GUESTS_INVALID_MESSAGE, parseMaxNonMemberGuests } from '@/lib/bookings/guest-policy'
import { invalidEmails, parseEmailList, parseNoticeNumber } from '@/lib/venues/slot-release-notice'
import { logger } from '@/lib/logger'
import type { AuthContext } from '@/lib/auth/types'
import type { Course } from '@/types'

const CALENDAR_COLORS = ['#16a34a', '#0ea5e9', '#8b5cf6', '#f59e0b', '#ef4444', '#ec4899']
function randomColor() { return CALENDAR_COLORS[Math.floor(Math.random() * CALENDAR_COLORS.length)] ?? '#16a34a' }

function isValidUrl(url: string): boolean {
  try {
    const p = new URL(url)
    return p.protocol === 'https:' || p.protocol === 'http:'
  } catch { return false }
}

export const PATCH = withAuth(
  async (req: NextRequest, ctx: AuthContext, routeCtx?: { params: Record<string, string> }) => {
    const id = routeCtx?.params?.['id']
    if (!id) return NextResponse.json({ error: 'Missing course id' }, { status: 400 })

    const body = await req.json() as Partial<Course> & { action?: string; rejection_reason?: string }
    const admin = createAdminClient()

    // Approve or reject a pending course
    if (body.action === 'approve' || body.action === 'reject') {
      const { data: course } = await admin.from('courses').select('*').eq('id', id).single()
      if (!course) return NextResponse.json({ error: 'Course not found' }, { status: 404 })
      if (course.approval_status !== 'pending') return NextResponse.json({ error: 'Course is not pending' }, { status: 409 })

      if (body.action === 'approve') {
        // Approving is what publishes a course to members, so it has to clear
        // the bar the member endpoints actually apply: GET /api/courses and
        // GET /api/bookings/availability both leave out a venue nobody can pay
        // at. That means a payment link only where the venue takes payment on
        // the app — a confirmed booking is sent to courses.payment_url to be
        // paid, so a Pay on App course without one has nowhere to send anybody,
        // while a pay-at-club course is settled with the club and never needed
        // a link.
        //
        // A course an admin created can't get here short of it (POST applies the
        // same rule). A course a host proposed arrives with no link — which is
        // fine, because it also arrives pay-at-club — and approving one that had
        // been switched to Pay on App used to succeed and produce a course that
        // was active, calendared, and invisible, with nothing saying why.
        if (!canTakePayment(course)) {
          return NextResponse.json(
            {
              error:
                'This venue takes payment on the app but has no payment link, so it would stay hidden from members — a confirmed booking has nowhere to be paid. Edit the course and either add the link or set it to Pay at club, then approve.',
            },
            { status: 400 }
          )
        }

        // The rounds waiting on this calendar, loaded before it exists — this is
        // the last moment anything can be changed without unpicking a calendar
        // in another system. Reused below to publish them.
        const { data: waiting } = await admin
          .from('hosted_events')
          .select('id, status, event_date, host:hosts(member_id)')
          .eq('course_id', id)
          .in('status', [...APPROVABLE_STATUSES])

        const approvable = (waiting ?? []).filter(
          e => canApproveEvent(e.status as string, e.event_date as string).ok,
        )

        // Two hosts holding the same block of the same club's day is the one
        // thing a new calendar can't be talked out of afterwards: it would be
        // built over a tee sheet somebody else already has. Both rounds are real
        // requests, so the answer is to name the two and stop — not to pick a
        // winner on the admin's behalf.
        if (approvable.length) {
          const atVenue = await loadOccupyingRounds(admin, {
            courseId: id,
            dates: approvable.map(e => String(e.event_date)),
          })
          const approvableIds = new Set(approvable.map(e => String(e.id)))
          const proposed: ExistingRound[] = atVenue.filter(r => approvableIds.has(r.eventId))
          const alreadyHeld: ExistingRound[] = atVenue.filter(r => !approvableIds.has(r.eventId))

          const conflicts = findRoundConflicts(
            proposed,
            alreadyHeld,
            course.meeting_duration_mins as number,
          )
          const first = conflicts[0]
          if (first) {
            const others = conflicts.length - 1
            return NextResponse.json(
              {
                error:
                  `Overlapping rounds — the calendar wasn't created. ` +
                  describeRoundConflict(first, course.name as string) +
                  (others > 0 ? ` ${others} other clash${others === 1 ? '' : 'es'} at this venue too.` : ''),
                conflicts: conflicts.map(c => ({
                  event_id: c.round.eventId,
                  date: c.round.date,
                  tee_time: c.round.teeTime,
                  clashes_with: {
                    event_id: c.existing.eventId,
                    host: c.existing.hostName,
                    tee_time: c.existing.teeTime,
                  },
                })),
              },
              { status: 409 }
            )
          }
        }

        let ghlCalendarId = course.ghl_calendar_id as string | null
        if (!ghlCalendarId) {
          try {
            ghlCalendarId = await createGHLCalendar({
              name: course.name,
              slug: course.slug,
              // eventTitle left to the house default ({{contact.name}}), so an
              // appointment in GHL is titled by who booked it.
              eventColor: randomColor(),
              seatsPerClass: course.seats_per_class,
              // Staffed by the hosts who will run it, rather than left to the
              // fallback assignee — see src/lib/hosts/provisioning.ts.
              teamMemberIds: await hostUserIdsForCourse(admin, id),
            })
          } catch (err) {
            return NextResponse.json({ error: `GHL calendar creation failed: ${String(err)}` }, { status: 502 })
          }
        }
        const { data, error } = await admin
          .from('courses')
          .update({ approval_status: 'active', ghl_calendar_id: ghlCalendarId, reviewed_by: ctx.userId })
          .eq('id', id).select().single()
        if (error) return NextResponse.json({ error: error.message }, { status: 500 })

        // Publish the rounds that were only ever waiting on this.
        //
        // A host proposing a venue creates the rounds they want there as real
        // hosted_events in 'pending_approval', and the one thing holding them
        // back is the calendar behind them — which approving the course is what
        // creates. So the events go live here rather than needing a second pass
        // through the hosted-events queue: the admin has already made the
        // decision this asks for, and leaving them pending left the host
        // reading "we're setting up the calendar" about a calendar that now
        // exists.
        //
        // Two gates here, on top of the overlap check above — which already
        // stopped the whole approval rather than holding a round, because a
        // calendar built over another host's tee sheet can't be undone from
        // this screen.
        //
        // canApproveEvent, as when approving by hand: only rounds still awaiting
        // approval, and never one whose date has gone.
        //
        // Then the calendar. A host proposing a venue picks the dates they want
        // before the venue has a calendar to ask, so those dates are a request,
        // not availability — and the calendar an admin then sets up is free to
        // disagree with every one of them. Publishing a round on a day the venue
        // has nothing open lists something no member can actually play, and it
        // makes the host's wishlist look like availability on a screen whose
        // whole job is to report what the venue has.
        //
        // So the calendar decides: a date it holds open is published (with the
        // capacity it actually has, replacing the number the host guessed at),
        // and a date it doesn't is left awaiting approval for an admin to sort
        // out with the host. Left, not rejected — the host asked for something
        // real, and the answer is a conversation rather than a deletion.
        let publishedEvents = 0
        let heldEvents = 0
        // Hosts who've already heard about this approval through their rounds.
        // The venue notice below is for whoever hasn't.
        const notified = new Set<string>()
        try {
          // `approvable` was read above, before the calendar was created — the
          // same set the overlap check cleared.
          if (approvable.length) {
            // `data` carries the calendar id this approval just created, which
            // is what makes there be anything to ask.
            const openByDate = await openSpotsByDate(
              admin,
              data as Course,
              Array.from(new Set(approvable.map(e => String(e.event_date)))),
            )

            const supported = approvable.filter(e => (openByDate.get(String(e.event_date)) ?? 0) > 0)
            const held = approvable.filter(e => !supported.includes(e))
            heldEvents = held.length

            // Capacity per date, so each round is listed with what its own day
            // has room for — two days at the same club rarely match.
            for (const event of supported) {
              const date = String(event.event_date)
              await admin
                .from('hosted_events')
                .update({
                  status: 'upcoming',
                  total_spots: openByDate.get(date),
                  reviewed_by: ctx.userId,
                  reviewed_at: new Date().toISOString(),
                  rejection_reason: null,
                })
                .eq('id', event.id)
                // The status filter is the race guard, exactly as it is on the
                // single-event route: a host cancelling mid-review must win.
                .in('status', [...APPROVABLE_STATUSES])
              publishedEvents += 1
            }

            // One piece of news per host per fact, not one per date — a host
            // with five rounds here doesn't want five notifications.
            const hostOf = (e: { host?: unknown }) => {
              const host = Array.isArray(e.host) ? e.host[0] : e.host
              return (host as { member_id?: string } | null)?.member_id ?? null
            }

            // Published: told about their own soonest date, the one they'll act
            // on first.
            const soonestByHost = new Map<string, string>()
            for (const e of supported) {
              const memberId = hostOf(e)
              if (!memberId) continue
              const date = String(e.event_date)
              const standing = soonestByHost.get(memberId)
              if (!standing || date < standing) soonestByHost.set(memberId, date)
            }
            for (const [memberId, date] of soonestByHost) {
              void notifyMember(
                memberId,
                NotificationTemplates.hostedEventApproved(data.name, date),
              ).catch(() => {})
              notified.add(memberId)
            }

            // Held: told how many, because this one needs them to do something.
            // They picked those dates before the venue had a calendar to ask, so
            // this is the first moment anyone could know they don't work.
            const heldByHost = new Map<string, number>()
            for (const e of held) {
              const memberId = hostOf(e)
              if (!memberId) continue
              heldByHost.set(memberId, (heldByHost.get(memberId) ?? 0) + 1)
            }
            for (const [memberId, count] of heldByHost) {
              void notifyMember(
                memberId,
                NotificationTemplates.hostedEventDatesHeld(data.name, count),
              ).catch(() => {})
              notified.add(memberId)
            }
          }
        } catch (err) {
          // The course is approved either way — the rounds can still be
          // published by hand from the hosted-events queue.
          console.error('[courses/approve] Publishing waiting events failed (non-fatal):', err)
        }

        // The member who proposed this venue, if nothing above already told them.
        //
        // A host asking for a venue with no rounds yet, or one whose rounds all
        // landed on days the calendar can't take, would otherwise watch a venue
        // go live in silence — the request they made would just stop being
        // pending, with nothing to say so.
        const requestedBy = data.requested_by as string | null
        if (requestedBy && !notified.has(requestedBy)) {
          void notifyMember(
            requestedBy,
            NotificationTemplates.venueApproved(data.name),
          ).catch(() => {})
        }

        // Grant host access to any host who already has an event at this club —
        // e.g. the host who proposed it while creating one — so their next event
        // here isn't blocked by the venue check. Best-effort; never blocks the
        // approval.
        try {
          const { data: eventHosts } = await admin
            .from('hosted_events')
            .select('host_id')
            .eq('course_id', id)
          const hostIds = Array.from(new Set((eventHosts ?? []).map(e => e.host_id)))
          if (hostIds.length) {
            await admin
              .from('host_venues')
              .upsert(hostIds.map(host_id => ({ host_id, course_id: id })), {
                onConflict: 'host_id,course_id',
                ignoreDuplicates: true,
              })
          }
        } catch (err) {
          console.error('[courses/approve] host_venues grant failed (non-fatal):', err)
        }

        // This is the "goes live" moment for a member-requested course.
        void activeCourseIds(admin, data.id)
          .then(courseIds => postAnnouncementToCourses(admin, courseIds, {
            type: 'new_course',
            authorId: ctx.userId,
            title: `New course added: ${data.name}`,
            body: `${data.name} is now available for booking. Check it out and get your next round on the books.`,
            metadata: { course_id: data.id },
          }))
          .catch(err => console.error('[courses/approve] Announcement post failed (non-fatal):', err))

        return NextResponse.json({ course: data, publishedEvents, heldEvents })
      }

      // reject — the reason is required, not optional. A rejected course is one
      // a member proposed and we turned down; without a note the next admin
      // seeing it has no idea whether it was a duplicate, out of area, or a
      // mistake, and the host who proposed it gets no answer either.
      const rejectionReason = body.rejection_reason?.trim() ?? ''
      if (!rejectionReason) {
        return NextResponse.json({ error: 'A reason is required to reject a course.' }, { status: 400 })
      }

      const { data, error } = await admin
        .from('courses')
        .update({
          approval_status: 'rejected',
          rejection_reason: sanitiseText(rejectionReason),
          reviewed_by: ctx.userId,
        })
        .eq('id', id).select().single()
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })

      try {
        await admin.from('admin_audit_log').insert({
          admin_id: ctx.userId,
          action: 'courses.rejected',
          target_type: 'course',
          target_id: id,
          payload: { name: data?.name, reason: rejectionReason },
        })
      } catch { /* table may not exist yet */ }

      return NextResponse.json({ course: data })
    }

    // General field update
    if ('slug' in body && body.slug) {
      const slug = body.slug.trim()
      if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
        return NextResponse.json({ error: 'Slug must be lowercase letters, numbers, and hyphens only' }, { status: 400 })
      }
      const { data: conflict } = await admin.from('courses').select('id').eq('slug', slug).neq('id', id).limit(1)
      if (conflict?.length) {
        return NextResponse.json({ error: `The slug "${slug}" is already taken. Choose a different one.` }, { status: 409 })
      }
    }

    if ('booking_url' in body && body.booking_url?.trim()) {
      if (!isValidUrl(body.booking_url.trim())) {
        return NextResponse.json({ error: 'Website must be a valid URL (e.g. https://example.com)' }, { status: 400 })
      }
    }

    if ('map_link' in body && body.map_link?.trim()) {
      if (!isValidUrl(body.map_link.trim())) {
        return NextResponse.json({ error: 'Map link must be a valid URL (e.g. https://maps.google.com/...)' }, { status: 400 })
      }
    }

    if ('timezone' in body && body.timezone && !validateTimezone(body.timezone, 'timezone').valid) {
      return NextResponse.json({ error: 'Timezone must be a valid IANA timezone (e.g. America/Los_Angeles)' }, { status: 400 })
    }

    // logo_url is required — reject attempts to clear it, but allow omitting
    // the key entirely (no change) or replacing it with a new upload.
    if ('logo_url' in body && !body.logo_url?.trim()) {
      return NextResponse.json({ error: 'A venue logo is required' }, { status: 400 })
    }

    // The payment link and the payment options are checked together, against
    // the row as it will be once this update lands — either one may be in this
    // request and either one alone decides nothing. Clearing the link is allowed
    // now, but only down to a venue that's settled at the club; a course with no
    // way to pay at all can't be booked and would drop out of the member lists.
    if ('payment_url' in body || 'payment_options' in body) {
      const { data: current } = await admin
        .from('courses')
        .select('payment_url, payment_options')
        .eq('id', id)
        .maybeSingle()
      if (!current) return NextResponse.json({ error: 'Course not found' }, { status: 404 })

      const changingOptions = 'payment_options' in body
      const nextOptions = changingOptions
        ? parsePaymentOptions(body.payment_options)
        : coursePaymentOptions(current)
      if (!nextOptions) {
        return NextResponse.json({ error: 'Choose at least one payment option' }, { status: 400 })
      }
      // Only written back when this request is the one changing them — reading
      // them to check the link must not turn into rewriting them.
      if (changingOptions) body.payment_options = nextOptions

      const nextUrl =
        'payment_url' in body
          ? body.payment_url?.trim() || null
          : ((current.payment_url as string | null) ?? null)
      if (nextUrl && !isValidUrl(nextUrl)) {
        return NextResponse.json({ error: 'Payment link must be a valid URL (e.g. https://example.com)' }, { status: 400 })
      }

      if (!canTakePayment({ payment_url: nextUrl, payment_options: nextOptions })) {
        return NextResponse.json(
          { error: 'A payment link is required while this venue takes payment on the app' },
          { status: 400 },
        )
      }
    }

    // Calendar uniqueness on edit: reject if the new calendar is already used by a different course
    if ('ghl_calendar_id' in body && body.ghl_calendar_id) {
      const { data: calConflict } = await admin
        .from('courses')
        .select('id, name')
        .eq('ghl_calendar_id', body.ghl_calendar_id)
        .neq('id', id)
        .limit(1)
      if (calConflict?.length) {
        return NextResponse.json(
          { error: `This GHL calendar is already assigned to "${calConflict[0]?.name ?? 'another course'}". Each course must use a unique calendar.` },
          { status: 409 }
        )
      }
    }

    const allowed: Array<keyof Course> = [
      'name', 'slug', 'logo_url', 'city', 'state', 'country', 'address', 'phone', 'map_link',
      'access_tag', 'timezone', 'active',
      'description', 'ghl_calendar_id', 'ghl_calendar_user_id', 'cost_per_player',
      'booking_rules', 'booking_url', 'payment_url', 'required_tags',
      // meeting_duration_mins is here because the calendar mirror below writes
      // it. The other five scheduling columns are not: a calendar is created on
      // GHL_CALENDAR_RULES, so nothing reads them and no screen sends them.
      'meeting_duration_mins', 'seats_per_class', 'max_players_per_day',
      'custom_slots_enabled', 'pinned', 'payment_options', 'allow_non_member_guests',
      'max_non_member_guests',
      'slot_release_notice_enabled', 'slot_release_notice_to', 'slot_release_notice_cc',
      'slot_release_notice_hours', 'slot_release_notice_min_players', 'slot_release_notice_body',
      'lead_host_member_id', 'tee_sheet_synced',
    ]
    const updates: Record<string, unknown> = {}
    for (const key of allowed) {
      if (key in body) updates[key] = body[key]
    }
    // A column that defaults to off stays a real boolean — a stray "false"
    // string would otherwise switch non-member guests on.
    if ('allow_non_member_guests' in updates) {
      updates.allow_non_member_guests = updates.allow_non_member_guests === true
    }
    // Slot-release notice (src/lib/venues/slot-release-notice.ts). Checked
    // here, not only on the form: a bad address is a notice that silently
    // never reaches the club.
    if ('slot_release_notice_enabled' in updates) {
      updates.slot_release_notice_enabled = updates.slot_release_notice_enabled === true
    }
    for (const key of ['slot_release_notice_to', 'slot_release_notice_cc'] as const) {
      if (!(key in updates)) continue
      const raw = typeof updates[key] === 'string' ? (updates[key] as string).trim() : ''
      const bad = invalidEmails(raw)
      if (bad.length) {
        return NextResponse.json({ error: `Not an email address: ${bad.join(', ')}` }, { status: 400 })
      }
      updates[key] = raw || null
    }
    if (updates.slot_release_notice_enabled === true && !parseEmailList(updates.slot_release_notice_to as string | null).length) {
      return NextResponse.json({ error: 'Enter the club’s email address for the open-slots email' }, { status: 400 })
    }
    for (const [key, max] of [['slot_release_notice_hours', 720], ['slot_release_notice_min_players', 100]] as const) {
      if (!(key in updates)) continue
      const n = parseNoticeNumber(updates[key], 1, max)
      if (n === null) {
        return NextResponse.json({ error: `The open-slots email needs a whole number from 1 to ${max}` }, { status: 400 })
      }
      updates[key] = n
    }
    if ('slot_release_notice_body' in updates) {
      const body = typeof updates.slot_release_notice_body === 'string' ? updates.slot_release_notice_body.trim() : ''
      updates.slot_release_notice_body = body ? body.slice(0, 5000) : null
    }

    // The lead host (20261206000001) must be an active host approved at this
    // venue, so the default host of its events is someone who may host there.
    // Which community the venue is in (Admin → Communities moves it).
    if ('community_id' in body) {
      const community = typeof body.community_id === 'string' ? body.community_id.trim() : ''
      if (community) {
        const { data: exists } = await admin.from('communities').select('id').eq('id', community).maybeSingle()
        if (!exists) return NextResponse.json({ error: 'That community no longer exists.' }, { status: 400 })
      }
      updates.community_id = community || null
    }
    if ('tee_sheet_synced' in updates) updates.tee_sheet_synced = updates.tee_sheet_synced === true
    if (updates.tee_sheet_synced === true) {
      // The sync (src/lib/tee-sheet/load.ts) reads one club's sheet.
      const { data: other } = await admin.from('courses').select('name').eq('tee_sheet_synced', true).neq('id', id).limit(1)
      if (other?.length) {
        return NextResponse.json({ error: `${other[0]?.name ?? 'Another venue'} already has its tee sheet kept by LinkUp. Only one venue can.` }, { status: 409 })
      }
    }
    if ('lead_host_member_id' in updates) {
      const lead = typeof updates.lead_host_member_id === 'string' ? updates.lead_host_member_id.trim() : ''
      if (!lead) {
        updates.lead_host_member_id = null
      } else {
        const { data: approved } = await admin
          .from('host_venues')
          .select('course_id, hosts!inner(member_id, status)')
          .eq('course_id', id)
          .eq('status', 'approved')
          .eq('hosts.member_id', lead)
          .eq('hosts.status', 'active')
          .limit(1)
        if (!approved?.length) {
          return NextResponse.json({ error: 'The lead host must be a host approved at this venue (Admin → Hosts).' }, { status: 400 })
        }
        updates.lead_host_member_id = lead
      }
    }

    // Refused rather than clamped, so what's saved is what the admin picked.
    if ('max_non_member_guests' in updates) {
      const max = parseMaxNonMemberGuests(updates.max_non_member_guests)
      if (max === null) {
        return NextResponse.json({ error: MAX_NON_MEMBER_GUESTS_INVALID_MESSAGE }, { status: 400 })
      }
      updates.max_non_member_guests = max
    }

    // Cap on pinned venues, the same rule pinned announcements are held to.
    // Counted server-side rather than trusted from the admin page, which can be
    // looking at a stale list — two admins pinning at once would otherwise both
    // pass a client check that said there was room for one.
    if (updates.pinned === true) {
      const { data: current } = await admin
        .from('courses')
        .select('pinned')
        .eq('id', id)
        .maybeSingle()
      if (current && !current.pinned) {
        const { count } = await admin
          .from('courses')
          .select('id', { count: 'exact', head: true })
          .eq('pinned', true)
        if ((count ?? 0) >= MAX_PINNED_COURSES) {
          return NextResponse.json(
            { error: `Maximum of ${MAX_PINNED_COURSES} venues can be pinned at a time.` },
            { status: 400 }
          )
        }
      }
    }
    // Sync access_tag from required_tags whenever tags are updated
    if ('required_tags' in updates) {
      const tags = updates.required_tags as string[]
      updates.access_tag = tags[0] ?? ''
    }
    // Normalise optional text/URL fields: empty string → null
    for (const key of ['booking_url', 'address', 'phone', 'map_link', 'ghl_calendar_id', 'payment_url'] as const) {
      if (key in updates) updates[key] = (updates[key] as string)?.trim() || null
    }
    if (!Object.keys(updates).length) return NextResponse.json({ error: 'No valid fields to update' }, { status: 400 })

    // Attaching a calendar used to overwrite meeting_duration_mins with that
    // calendar's slotDuration. It doesn't any more, and mustn't: a slot is one
    // tee time — a fixed 20 minutes, see GHL_CALENDAR_RULES — while
    // meeting_duration_mins is how long a round runs, the figure the host clash
    // check and the member's "round finished" time are built on. They were the
    // same number only while the calendar was created from the course.

    const { data, error } = await admin.from('courses').update(updates).eq('id', id).select().single()
    if (error) {
      // Concurrent edit raced past the pre-checks above and hit a unique
      // constraint (slug or ghl_calendar_id) — surface the same clean 409
      // instead of a raw 500.
      if (error.code === '23505') {
        if (error.message.includes('courses_ghl_calendar_id_unique')) {
          return NextResponse.json(
            { error: 'This GHL calendar is already assigned to another course. Each course must use a unique calendar.' },
            { status: 409 }
          )
        }
        const attemptedSlug = typeof updates.slug === 'string' ? updates.slug : 'value'
        return NextResponse.json({ error: `The slug "${attemptedSlug}" is already taken. Choose a different one.` }, { status: 409 })
      }
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    return NextResponse.json({ course: data })
  },
  { requireAdmin: true, skipGHLCheck: true }
)

// Hard-delete a course.
//
// Safety rules (checked before any mutation):
//   1. ANY booking for this course (active, past, or cancelled) blocks deletion —
//      bookings are financial/play-history records that must be preserved.
//   2. Any member with this as their home_course_id also blocks deletion —
//      reassign those members first.
//
// If both checks pass the course has no meaningful history and can be removed.
// Related content rows (announcements, conversations, member_events, focus_linkups)
// are deleted as part of the same operation since they carry no financial weight.
//
// Use Archive (approval_status = 'archived') for courses with any booking history.
export const DELETE = withAuth(
  async (req: NextRequest, ctx: AuthContext, routeCtx?: { params: Record<string, string> }) => {
    const id = routeCtx?.params?.['id']
    if (!id) return NextResponse.json({ error: 'Missing course id' }, { status: 400 })

    // Deleting a course removes the row outright, so the only place the "why"
    // can survive is the audit log — which makes the note the entire record of
    // this decision. Required for that reason, not as a speed bump.
    const body = await req.json().catch(() => ({})) as { reason?: string }
    const reason = body.reason?.trim() ?? ''
    if (!reason) {
      return NextResponse.json({ error: 'A reason is required to delete a course.' }, { status: 400 })
    }

    const admin = createAdminClient()

    // 1. Check ALL bookings — any status (active, past, cancelled)
    const [totalBookingsRes, activeBookingsRes, homeMembersRes] =
      await Promise.all([
        admin.from('bookings').select('id', { count: 'exact', head: true }).eq('course_id', id),
        admin.from('bookings').select('id', { count: 'exact', head: true }).eq('course_id', id).neq('status', 'cancelled'),
        admin.from('members').select('id', { count: 'exact', head: true }).eq('home_course_id', id),
      ])

    // Fail secure: if any safety check itself failed, block the delete rather
    // than treating a DB error as "no bookings/members found".
    const checkError = totalBookingsRes.error ?? activeBookingsRes.error ?? homeMembersRes.error
    if (checkError) {
      return NextResponse.json({ error: `Could not verify it's safe to delete this course: ${checkError.message}` }, { status: 500 })
    }

    const totalBookings = totalBookingsRes.count
    const activeBookings = activeBookingsRes.count
    const homeMembers = homeMembersRes.count

    const reasons: string[] = []
    if ((totalBookings ?? 0) > 0) {
      const active = activeBookings ?? 0
      const past = (totalBookings ?? 0) - active
      const parts = []
      if (active > 0) parts.push(`${active} active booking${active !== 1 ? 's' : ''}`)
      if (past > 0) parts.push(`${past} past/cancelled booking${past !== 1 ? 's' : ''}`)
      reasons.push(`Booking history: ${parts.join(', ')} — these are financial records and cannot be removed`)
    }
    if ((homeMembers ?? 0) > 0) {
      reasons.push(`${homeMembers} member${(homeMembers ?? 0) !== 1 ? 's have' : ' has'} this as their home course — reassign them first`)
    }

    if (reasons.length > 0) {
      return NextResponse.json(
        {
          error: `Cannot delete this course:\n• ${reasons.join('\n• ')}\n\nArchive it instead to hide it from members while preserving records.`,
          reasons,
        },
        { status: 409 }
      )
    }

    // Safe to delete — clean up related content rows first, then the course.
    // Read the identifying fields before the row goes: the audit entry has to
    // stand on its own afterwards, and a bare uuid tells nobody anything.
    const { data: course } = await admin
      .from('courses')
      .select('ghl_calendar_id, name, slug, city, state, approval_status')
      .eq('id', id)
      .single()

    // Delete content records that reference this course (no financial significance)
    await Promise.all([
      admin.from('announcements').delete().eq('course_id', id),
      admin.from('conversations').delete().eq('course_id', id),
      admin.from('member_events').delete().eq('course_id', id),
      admin.from('focus_linkups').delete().eq('course_id', id),
    ])

    // Delete the course (course_memberships cascade automatically via FK)
    const { error } = await admin.from('courses').delete().eq('id', id)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })

    // Written after the delete succeeds, so the log never claims something that
    // didn't happen. This entry is now the only record the course ever existed.
    try {
      await admin.from('admin_audit_log').insert({
        admin_id: ctx.userId,
        action: 'courses.deleted',
        target_type: 'course',
        target_id: id,
        payload: {
          reason,
          name: course?.name,
          slug: course?.slug,
          city: course?.city,
          state: course?.state,
          approval_status: course?.approval_status,
        },
      })
    } catch { /* table may not exist yet */ }

    logger.info('Course deleted by admin', {
      action: 'admin.course.deleted',
      userId: ctx.userId,
      metadata: { course_id: id, name: course?.name },
    })

    // Clean up GHL calendar (best-effort, non-fatal)
    if (course?.ghl_calendar_id) await deleteGHLCalendar(course.ghl_calendar_id)

    return NextResponse.json({ ok: true })
  },
  { requireAdmin: true, skipGHLCheck: true }
)
