export const dynamic = 'force-dynamic'

// ============================================================
// POST /api/bookings/create
// Creates a GHL calendar appointment then writes one Supabase
// booking row per player. GHL's booking pipeline handles
// opportunity creation automatically after the appointment.
//
// Flow:
//   1. Validate member
//   2. Create GHL calendar appointment
//   3. Write one booking row per player to Supabase (NEW_BOOKING_STATUS, or
//      PAY_AT_CLUB_BOOKING_STATUS where the venue only takes club payment)
//
// GET /api/bookings/create?month=YYYY-MM&courseId=...
//   Returns available tee-time slots from the GHL Aviara calendar.
// ============================================================

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'
import { createRouteHandlerClient, createAdminClient } from '@/lib/supabase-server'
import { getAvailableSlots, createBooking, getContactByEmail, resolveMeetingDurationMins } from '@/lib/ghl/client'
import { resolveAppointmentIso } from '@/lib/ghl/booking-time'
import { logActivity } from '@/lib/activity/log'
import { refuseGuest } from '@/lib/auth/guest'
import { linkGuestToMember, provisionNonMemberGuest } from '@/lib/bookings/non-member-guest'
import type { ProvisionedGuest } from '@/lib/bookings/non-member-guest'
import { sendBookingInvitations } from '@/lib/bookings/send-invitations'
import { NotificationTemplates } from '@/lib/push'
import { kept, notifyMember } from '@/lib/notify'
import { sendEmailToAdmins, sendEmailToMember } from '@/lib/email/send'
import { validateEmail, validateString, sanitiseText, validateUUID } from '@/lib/validation'
import { findPendingPaymentBookings, findMembersWithPendingPayment, pendingPaymentBlockMessage } from '@/lib/bookings/pending-payment'
import { buildCustomSlots, loadForcedOpenDays, NON_HOLDING_STATUSES, slotsForDate } from '@/lib/bookings/availability'
import { offersGroupTable, teeTimesOnDay } from '@/lib/bookings/group-table'
import { formatInTimeZone } from 'date-fns-tz'
import { isInsideJoinOnlyWindow, joinOnlyWindowMessage, openDayKey } from '@/lib/bookings/lead-time'
import { bookingAmountDue } from '@/lib/bookings/price'
import { seatPlayingHost } from '@/lib/bookings/playing-host'
import {
  allowsNonMemberGuests,
  maxNonMemberGuests,
  NON_MEMBER_GUESTS_DISABLED_MESSAGE,
  nonMemberGuestLimitMessage,
  withinNonMemberGuestLimit,
} from '@/lib/bookings/guest-policy'
import { isPaidBy, PAID_BY_REQUIRED_MESSAGE } from '@/lib/bookings/invitations'
import {
  PAY_AT_CLUB,
  coursePaymentOptions,
  offersPayNow,
  type PaymentOption,
} from '@/lib/bookings/payment-options'
import { format } from 'date-fns'
import { formatTeeTime, nameOrEmail, titleCaseName } from '@/lib/utils'
import type { AdditionalPlayer, Course } from '@/types'

// Total players per booking is capped at 4 (mirrors validateBookingPayload),
// so at most 3 additional players may accompany the primary booker.
const MAX_ADDITIONAL_PLAYERS = 3
import { calendarLive } from '@/lib/calendar/live'
import { roundCalendarEntry } from '@/lib/email/calendar'
import {
  NEW_BOOKING_STATUS,
  PAY_AT_CLUB_BOOKING_STATUS,
  AVIARA_TIMEZONE,
  AVIARA_ADDRESS,
  FALLBACK_ROUND_DURATION_MINUTES,
  DEFAULT_MAX_PLAYERS_PER_DAY,
} from '@/lib/constants'

const AVIARA_CALENDAR_ID = process.env.GHL_AVIARA_CALENDAR_ID ?? ''
const AVIARA_CALENDAR_USER_ID = process.env.GHL_AVIARA_CALENDAR_USER_ID ?? ''

// ============================================================
// GET /api/bookings/create?month=YYYY-MM&courseId=...
// Returns all available slots for the month, keyed by date.
// ============================================================
export async function GET(request: NextRequest) {
  const cookieStore = cookies()
  const supabase = createRouteHandlerClient(cookieStore)

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  // A guest has no booking to make — see refuseGuest.
  const guestRefusal = await refuseGuest(supabase, user.id)
  if (guestRefusal) return guestRefusal

  const { searchParams } = new URL(request.url)
  const month = searchParams.get('month')
  if (!month || !/^\d{4}-\d{2}$/.test(month)) {
    return NextResponse.json({ error: 'month parameter required (YYYY-MM)' }, { status: 400 })
  }

  const courseId = searchParams.get('courseId')

  const [yearStr, monthStr] = month.split('-')
  const year = parseInt(yearStr ?? '0', 10)
  const monthIdx = parseInt(monthStr ?? '1', 10) - 1
  const startDate = format(new Date(year, monthIdx, 1), 'yyyy-MM-dd')
  const endDate = format(new Date(year, monthIdx + 1, 0), 'yyyy-MM-dd')

  let calendarId = AVIARA_CALENDAR_ID
  // Slot listing is always displayed in the *course's own* timezone — a tee
  // time is an appointment at that venue's local wall-clock time, regardless
  // of where the browsing member happens to be.
  let timezone = AVIARA_TIMEZONE
  let calendarUserId: string | undefined = AVIARA_CALENDAR_USER_ID || undefined

  // Only used if GHL can't tell us the calendar's own slot duration.
  let fallbackDurationMins = FALLBACK_ROUND_DURATION_MINUTES
  let storedDurationMins: number | null = null
  let customSlotsEnabled = false

  if (courseId) {
    const adminSupabase = createAdminClient()
    const { data: course } = await adminSupabase
      .from('courses')
      .select('ghl_calendar_id, ghl_calendar_user_id, timezone, meeting_duration_mins, custom_slots_enabled')
      .eq('id', courseId)
      .eq('approval_status', 'active')
      .single()

    if (!course?.ghl_calendar_id) {
      return NextResponse.json({ error: 'Course not found or booking not yet configured' }, { status: 404 })
    }
    calendarId = course.ghl_calendar_id
    calendarUserId = course.ghl_calendar_user_id || undefined
    timezone = course.timezone || AVIARA_TIMEZONE
    storedDurationMins = course.meeting_duration_mins ?? null
    fallbackDurationMins = course.meeting_duration_mins || FALLBACK_ROUND_DURATION_MINUTES
    customSlotsEnabled = course.custom_slots_enabled === true
  }

  // The round length comes from this course's GHL calendar, so the client can
  // render "until ~X" without assuming any duration of its own.
  const durationMins = await resolveMeetingDurationMins(calendarId, fallbackDurationMins)

  // Browsing tee times is the most frequent read of a calendar's rules, so use it
  // to keep the course row's mirror of the duration current. Screens that can't
  // reach GHL themselves (the admin bookings list) read that mirror.
  if (courseId && storedDurationMins !== durationMins) {
    void createAdminClient()
      .from('courses')
      .update({ meeting_duration_mins: durationMins })
      .eq('id', courseId)
      .then(() => {}, () => {})
  }

  const ghlSlots = await getAvailableSlots({
    calendarId,
    startDate,
    endDate,
    timezone,
    userId: calendarUserId,
    sendSeatsPerSlot: true,
    fallbackDurationMins,
  })

  // Custom courses: admin curation applies ONLY to the specific dates that have
  // curated rows — those dates use the custom tee times instead of GHL's. Every
  // other date is left untouched and keeps its normal GHL availability.
  const slots = customSlotsEnabled && courseId
    ? { ...ghlSlots, ...(await buildCustomSlots(createAdminClient(), courseId, startDate, endDate, timezone, durationMins)) }
    : ghlSlots

  return NextResponse.json({ slots, timezone, durationMins })
}

// ============================================================
// POST — create GHL appointment then Supabase booking rows
// ============================================================
export async function POST(request: NextRequest) {
  const cookieStore = cookies()
  const supabase = createRouteHandlerClient(cookieStore)

  const { data: { user } } = await supabase.auth.getUser()
  if (!user) return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  // A guest has no booking to make — see refuseGuest.
  const guestRefusal = await refuseGuest(supabase, user.id)
  if (guestRefusal) return guestRefusal
  // Once the community calendar is live, members join events there instead
  // (src/lib/calendar/live.ts). A Book screen left open from before still
  // lands here, so it's refused here rather than only hidden.
  if (await calendarLive()) {
    return NextResponse.json(
      { error: 'Booking has moved to the calendar. Open Book to find a round.', code: 'calendar_live' },
      { status: 409 },
    )
  }

  let body: unknown
  try {
    body = await request.json()
  } catch (e) {
    console.error('[booking/create] Failed to parse request body:', e)
    return NextResponse.json({ error: 'Invalid request body' }, { status: 400 })
  }

  const { startTime: slotStartTime, focusLinkupId, additionalPlayers, courseId, onBehalfOfMemberId } = body as {
    startTime: string
    focusLinkupId?: string
    additionalPlayers?: AdditionalPlayer[]
    courseId?: string
    /** Admin only: book as this member — see below. */
    onBehalfOfMemberId?: string
  }
  const rawExtraPlayers = additionalPlayers ?? []

  if (!slotStartTime) {
    return NextResponse.json({ error: 'startTime is required' }, { status: 400 })
  }

  // Cap the group server-side — the client limit is advisory only.
  if (rawExtraPlayers.length > MAX_ADDITIONAL_PLAYERS) {
    return NextResponse.json({ error: 'A booking can include at most 4 players' }, { status: 400 })
  }

  // Players added without a member account are non-member invites: they need a
  // valid email and phone (names are optional) and trigger an admin alert.
  for (const p of rawExtraPlayers) {
    if (!validateEmail(p.email).valid) {
      return NextResponse.json({ error: 'A valid email is required for each added player' }, { status: 400 })
    }
    for (const name of [p.firstName, p.lastName]) {
      if (name && !validateString(name, 'name', { max: 100 }).valid) {
        return NextResponse.json({ error: 'Player names must be 100 characters or fewer' }, { status: 400 })
      }
    }
    const isNonMember = p.isNonMember || !p.memberId
    if (isNonMember && (typeof p.mobile !== 'string' || p.mobile.trim().length < 7)) {
      return NextResponse.json({ error: 'A phone number is required for each non-member guest' }, { status: 400 })
    }
    // Who pays for this seat is the booker's to say, and there's no default.
    if (!isPaidBy(p.paidBy)) {
      return NextResponse.json({ error: PAID_BY_REQUIRED_MESSAGE }, { status: 400 })
    }
  }

  // Strip any HTML from free-text names before they reach GHL, the bookings
  // table, or the admin CSV export.
  const extraPlayers: AdditionalPlayer[] = rawExtraPlayers.map((p) => ({
    ...p,
    firstName: p.firstName ? sanitiseText(p.firstName) : p.firstName,
    lastName: p.lastName ? sanitiseText(p.lastName) : p.lastName,
  }))
  // Non-members are NOT booked in GHL here — they're held as pending requests
  // for admin approval. Only the booker and existing-member guests are booked.
  const nonMemberPlayers = extraPlayers.filter((p) => p.isNonMember || !p.memberId)
  const memberPlayers = extraPlayers.filter((p) => !(p.isNonMember || !p.memberId))

  console.log('[booking/create] Request:', {
    userId: user.id,
    slotStartTime,
    memberGuests: memberPlayers.length,
    nonMemberGuests: nonMemberPlayers.length,
  })

  // Convert slot ISO datetime to date + time in event/Aviara timezone
  const slotMoment = new Date(slotStartTime)
  if (isNaN(slotMoment.getTime())) {
    return NextResponse.json({ error: 'Invalid startTime value' }, { status: 400 })
  }

  const adminSupabase = createAdminClient()

  // ---- Who the booking is for -------------------------------------------
  //
  // Normally the signed-in member. An admin may book on a member's behalf from
  // /admin/bookings by naming them: the round is then that member's in every
  // respect — their row, their payment-due gate, their invitations sent under
  // their name — and goes through every rule below exactly as if they had
  // booked it themselves. Only the identity check differs.
  let bookerId = user.id
  let bookedByAdminId: string | null = null
  if (onBehalfOfMemberId && onBehalfOfMemberId !== user.id) {
    if (!validateUUID(onBehalfOfMemberId, 'member id').valid) {
      return NextResponse.json({ error: 'Invalid member' }, { status: 400 })
    }
    const { data: caller } = await adminSupabase
      .from('members')
      .select('is_admin')
      .eq('id', user.id)
      .single()
    if (!caller?.is_admin) {
      return NextResponse.json({ error: 'Only an admin can book for another member.' }, { status: 403 })
    }
    bookerId = onBehalfOfMemberId
    bookedByAdminId = user.id
  }

  // Through the service role when an admin is booking for someone else — the
  // member row isn't theirs to read under RLS.
  const { data: member, error: memberError } = await (bookedByAdminId ? adminSupabase : supabase)
    .from('members')
    .select('id, home_course_id, first_name, last_name, email, phone, ghl_contact_id')
    .eq('id', bookerId)
    .single()

  if (memberError || !member) {
    console.error('[booking/create] Member lookup failed:', memberError)
    return NextResponse.json({ error: 'Member not found' }, { status: 404 })
  }

  console.log('[booking/create] Member found:', { memberId: member.id, courseId: member.home_course_id, bookedByAdminId })

  // Nobody can be both the booker and one of their own added players.
  if (extraPlayers.some(p => p.memberId === bookerId)) {
    return NextResponse.json({ error: 'The booker is already on this tee time — remove them from the added players.' }, { status: 400 })
  }

  // First-in-first-out: a member may only hold bookings awaiting payment
  // (status 'availability_confirmed' — a payment link has been sent) — every
  // one of them must be paid before another booking can be created, across
  // any course. Since this rule is being added to an app already in
  // production, a member may already have more than one booking awaiting
  // payment on their account; surface all of them, not just one. Check this
  // before touching GHL so a blocked member fails fast with a clear message.
  const pendingBookings = await findPendingPaymentBookings(adminSupabase, bookerId)
  if (pendingBookings.length) {
    return NextResponse.json(
      { error: pendingPaymentBlockMessage(pendingBookings), pendingBookings },
      { status: 409 },
    )
  }

  // Resolve course calendar settings — use the selected course when provided,
  // fall back to the Aviara env-var constants for backward compatibility.
  let eventCalendarId = AVIARA_CALENDAR_ID
  let eventTimezone = AVIARA_TIMEZONE
  let eventAddress = AVIARA_ADDRESS
  let eventDurationMinutes = FALLBACK_ROUND_DURATION_MINUTES
  let eventCourseName = 'Aviara'
  let resolvedCourseId: string = member.home_course_id
  // Course details echoed back on the created rows so the client can render the
  // correct course name immediately (the create RPC doesn't join `courses`).
  let courseForResponse: { name: string; city: string; state: string; payment_url: string | null; payment_options: PaymentOption[]; timezone: string; cost_per_player: number | null } | null = null

  const { data: course } = await adminSupabase
    .from('courses')
    .select('id, ghl_calendar_id, ghl_calendar_user_id, timezone, name, address, city, state, payment_url, payment_options, meeting_duration_mins, cost_per_player, allow_non_member_guests, max_non_member_guests, custom_slots_enabled, playing_host_member_id')
    .eq('id', courseId || resolvedCourseId)
    .eq('approval_status', 'active')
    .single()

  if (courseId) {
    if (!course?.ghl_calendar_id) {
      return NextResponse.json({ error: 'Course not found or booking not yet configured' }, { status: 404 })
    }
    eventCalendarId = course.ghl_calendar_id
    eventTimezone = course.timezone || AVIARA_TIMEZONE
    eventAddress = course.address || course.city || AVIARA_ADDRESS
    eventDurationMinutes = course.meeting_duration_mins || FALLBACK_ROUND_DURATION_MINUTES
    eventCourseName = course.name
    resolvedCourseId = course.id
  }

  // Non-member guests only where the venue takes them. The booking screen hides
  // the option at a venue that doesn't, so this is a stale screen or a direct
  // post — refused before any GHL work.
  if (nonMemberPlayers.length > 0 && !allowsNonMemberGuests(course)) {
    return NextResponse.json({ error: NON_MEMBER_GUESTS_DISABLED_MESSAGE }, { status: 400 })
  }

  // And no more of them than the venue takes per booking — see guest-policy.
  const nonMemberLimit = maxNonMemberGuests(course)
  if (!withinNonMemberGuestLimit(0, nonMemberPlayers.length, nonMemberLimit)) {
    return NextResponse.json({ error: nonMemberGuestLimitMessage(nonMemberLimit) }, { status: 400 })
  }

  // The appointment's length is whatever this course's GHL calendar says a round
  // is. The course row only supplies the fallback for when GHL is unreachable.
  eventDurationMinutes = await resolveMeetingDurationMins(eventCalendarId, eventDurationMinutes)

  // Keep the course row in step with GHL so the member and admin screens can show
  // the right end time without each of them calling GHL. Best-effort.
  if (course && course.meeting_duration_mins !== eventDurationMinutes) {
    void adminSupabase
      .from('courses')
      .update({ meeting_duration_mins: eventDurationMinutes })
      .eq('id', course.id)
      .then(() => {}, () => {})
  }

  // What a round costs at THIS venue. Courses carry their own green fee;
  // BOOKING_PRICE_USD is the house default for one that hasn't set it. Resolved
  // through bookingAmountDue so the price written onto the row and the price any
  // later screen derives from the course row are the same rule.
  const pricePerPlayer = bookingAmountDue({ cost_per_player: course?.cost_per_player })

  if (course) {
    courseForResponse = {
      name: course.name,
      city: course.city,
      state: course.state,
      payment_url: course.payment_url ?? null,
      payment_options: coursePaymentOptions(course),
      timezone: course.timezone,
      cost_per_player: course.cost_per_player ?? null,
    }
  }

  const localParts = new Intl.DateTimeFormat('en-CA', {
    timeZone: eventTimezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit',
    hour12: false,
  }).formatToParts(slotMoment)
  const lp = (type: string) => localParts.find(p => p.type === type)?.value ?? '00'
  const bookingDate = `${lp('year')}-${lp('month')}-${lp('day')}`
  const timeNormalized = `${lp('hour')}:${lp('minute')}:${lp('second')}`

  console.log('[booking/create] Resolved in event/Aviara timezone:', { bookingDate, timeNormalized })

  // ---- The last few days: join a round, don't start one --------------------
  //
  // Inside the window a venue-day with nobody on it is closed. The calendar
  // already hides such a day, so reaching here means either a stale month in a
  // client that has been open a while, or someone posting straight at the
  // endpoint — and the day is the club's either way. See @/lib/bookings/lead-time.
  //
  // "Today" in the venue's own timezone, like the date above: a club an hour
  // ahead enters the window before one behind it.
  const todayAtVenue = new Intl.DateTimeFormat('en-CA', {
    timeZone: eventTimezone,
    year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date())

  if (isInsideJoinOnlyWindow(bookingDate, todayAtVenue)) {
    const [{ count: heldThatDay }, forcedOpen] = await Promise.all([
      adminSupabase
        .from('bookings')
        .select('id', { count: 'exact', head: true })
        .eq('course_id', resolvedCourseId)
        .eq('booking_date', bookingDate)
        .not('status', 'in', NON_HOLDING_STATUSES),
      // An admin may have opened the day by hand — the same table the
      // calendar reads, so a day it offers isn't refused here.
      loadForcedOpenDays(adminSupabase, [resolvedCourseId], bookingDate, bookingDate),
    ])

    if (!heldThatDay && !forcedOpen.has(openDayKey(resolvedCourseId, bookingDate))) {
      console.log('[booking/create] Refused: inside the join-only window with nobody booked', {
        courseId: resolvedCourseId, bookingDate, todayAtVenue,
      })
      return NextResponse.json({ error: joinOnlyWindowMessage() }, { status: 409 })
    }
  }

  // ---- Validate everyone up front, before touching GHL --------------------
  // Fail fast with a clear message rather than getting partway through and
  // hitting an opaque GHL error.

  // 1. The booker must have a GHL contact to create their appointment.
  if (!member.ghl_contact_id) {
    return NextResponse.json(
      { error: "Your account isn't set up for booking yet. Please contact support." },
      { status: 422 }
    )
  }

  // 2. Resolve every member guest from the database (don't trust client-supplied
  //    details) and confirm each exists and has a GHL contact.
  const memberGuestIds = [...new Set(memberPlayers.map(p => p.memberId).filter((id): id is string => Boolean(id)))]
  const memberRowById: Record<string, { id: string; ghl_contact_id: string | null; email: string; phone: string | null; first_name: string; last_name: string }> = {}
  if (memberGuestIds.length) {
    const { data: guestRows } = await adminSupabase
      .from('members')
      .select('id, ghl_contact_id, email, phone, first_name, last_name')
      .in('id', memberGuestIds)
    for (const row of guestRows ?? []) memberRowById[row.id] = row

    for (const p of memberPlayers) {
      const row = p.memberId ? memberRowById[p.memberId] : undefined
      if (!row) {
        return NextResponse.json(
          { error: 'A selected member could not be found. Please remove and re-add them.' },
          { status: 422 }
        )
      }
      if (!row.ghl_contact_id) {
        return NextResponse.json(
          { error: `${row.first_name} ${row.last_name} can't be booked yet — please remove them and try again.` },
          { status: 422 }
        )
      }
    }

    // The FIFO gate also applies to member guests: a booker can't pull a fellow
    // member into a group round while that member still owes for one of their
    // own. Block the whole booking with a name-specific message so the booker
    // knows exactly who to remove — mirrors the client-side flag, and is the
    // authoritative check (runs before any GHL work).
    const guestsWithPending = await findMembersWithPendingPayment(adminSupabase, memberGuestIds)
    if (guestsWithPending.size) {
      const names = [...guestsWithPending].map((id) => {
        const r = memberRowById[id]
        return r ? titleCaseName(`${r.first_name} ${r.last_name}`.trim()) : 'A selected member'
      })
      const list =
        names.length === 1
          ? names[0]
          : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`
      const verb = names.length === 1 ? 'has' : 'have'
      return NextResponse.json(
        {
          error: `${list} ${verb} a payment due on an existing booking. Please remove them — they can be added once it's paid.`,
          blockedMemberIds: [...guestsWithPending],
        },
        { status: 409 }
      )
    }
  }

  // 3. A non-member must be genuinely new. Reject any whose email already belongs to
  // a LinkUp member or an existing GHL contact (those should be added via member
  // search, not as a guest). Run before any GHL appointment is created.
  for (const p of nonMemberPlayers) {
    const { data: memberMatches } = await adminSupabase
      .from('members')
      .select('id')
      .ilike('email', p.email)
      .limit(1)
    if (memberMatches && memberMatches.length > 0) {
      return NextResponse.json(
        { error: `${p.email} is already a LinkUp member — add them using member search instead.` },
        { status: 409 }
      )
    }

    const existingContact = await getContactByEmail(p.email)
    if (existingContact) {
      return NextResponse.json(
        { error: `${p.email} already exists in our system. Please use a different email or add them as a member.` },
        { status: 409 }
      )
    }
  }

  // Build start/end ISO strings with AVIARA_TIMEZONE offset — format: "YYYY-MM-DDTHH:MM:SS±HHMM"
  // A misconfigured course timezone (invalid IANA string) throws here — the admin
  // routes validate on write, but this guards against any pre-existing bad data.
  let startIso: string
  let endIso: string
  try {
    ({ startIso, endIso } = resolveAppointmentIso(bookingDate, timeNormalized, eventTimezone, eventDurationMinutes))
  } catch (err) {
    console.error('[booking/create] Invalid course timezone:', eventTimezone, String(err))
    return NextResponse.json(
      { error: 'This course is misconfigured (invalid timezone). Please contact support.' },
      { status: 422 }
    )
  }

  const bookingParams = {
    calendarId: eventCalendarId,
    title: `LinkUp @ ${eventCourseName}`,
    startTime: startIso,
    endTime: endIso,
    timezone: eventTimezone,
    address: eventAddress,
  }

  // ---- Daily capacity: max players per course per DATE ---------------------
  // Read the per-course cap (courses.max_players_per_day). The actual count +
  // reservation happen atomically in our DB below (create_bookings_for_day),
  // scoped to this course + date across all tee times.
  const { data: capRow } = await adminSupabase
    .from('courses')
    .select('max_players_per_day')
    .eq('id', resolvedCourseId)
    .single()
  const maxPlayersPerDay = capRow?.max_players_per_day ?? DEFAULT_MAX_PLAYERS_PER_DAY

  // How this round will be paid, decided here rather than asked for later.
  //
  // A venue that takes payment on the app leaves this null — the member may
  // still choose the club once availability is confirmed, and that choice is a
  // real one. A venue that takes nothing else has no choice in it: there is no
  // checkout to send anybody to, so the round is created settled at the club
  // rather than sitting on the member's payment banner until they press a button
  // to pick the only option there was.
  const paymentMethod = offersPayNow(course) ? null : PAY_AT_CLUB
  // And with it, what the round opens at. A club-only round has nothing for the
  // app to confirm, so it opens confirmed rather than waiting on a payment that
  // will never come through us — see PAY_AT_CLUB_BOOKING_STATUS.
  const bookingStatus =
    paymentMethod === PAY_AT_CLUB ? PAY_AT_CLUB_BOOKING_STATUS : NEW_BOOKING_STATUS

  // Step 1: Build one booking row per player. GHL appointments are created
  // AFTER the DB reserves the seats, so ghl_booking_id starts null and is
  // backfilled below. Every row consumes a seat: the booker, each member
  // guest, and each pending non-member (held while awaiting admin approval).
  const rows = [
    {
      member_id: bookerId,
      course_id: resolvedCourseId,
      booking_date: bookingDate,
      tee_time: timeNormalized,
      players: 1,
      guest_name: null as string | null,
      player_member_id: null as string | null,
      additional_players: [] as typeof extraPlayers,
      status: bookingStatus,
      amount_charged: pricePerPlayer,
      focus_linkup_id: focusLinkupId ?? null,
      ghl_booking_id: null as string | null,
      payment_method: paymentMethod,
    },
    ...memberPlayers.map((p) => ({
      member_id: bookerId,
      course_id: resolvedCourseId,
      booking_date: bookingDate,
      tee_time: timeNormalized,
      players: 1,
      guest_name: [p.firstName, p.lastName].filter(Boolean).join(' ').trim() || p.email,
      player_member_id: p.memberId ?? null,
      additional_players: [p],
      status: bookingStatus,
      amount_charged: pricePerPlayer,
      focus_linkup_id: focusLinkupId ?? null,
      ghl_booking_id: null as string | null,
      payment_method: paymentMethod,
      // An added player is invited, not just placed — see @/lib/bookings/invitations.
      paid_by_booker: p.paidBy === 'booker',
      invite_status: 'pending',
    })),
    // Non-members take a seat on the same terms as anyone else. Their GHL
    // contact and member row are created below, right after the seats are
    // reserved — the admin Setup step this used to wait on never decided
    // anything, it just typed in what the booker had already supplied.
    ...nonMemberPlayers.map((p) => ({
      member_id: bookerId,
      course_id: resolvedCourseId,
      booking_date: bookingDate,
      tee_time: timeNormalized,
      players: 1,
      guest_name: [p.firstName, p.lastName].filter(Boolean).join(' ').trim() || p.email,
      player_member_id: null as string | null,
      additional_players: [p],
      status: bookingStatus,
      amount_charged: pricePerPlayer,
      focus_linkup_id: focusLinkupId ?? null,
      ghl_booking_id: null as string | null,
      payment_method: paymentMethod,
      // An added player is invited, not just placed — see @/lib/bookings/invitations.
      paid_by_booker: p.paidBy === 'booker',
      invite_status: 'pending',
    })),
  ]

  // Step 2: Atomically reserve seats + insert rows. The DB serializes
  // concurrent bookings for this course+date under an advisory lock and rejects
  // the WHOLE group if it would exceed the daily cap (raises DAY_FULL:<remaining>).
  console.log('[booking/create] Reserving', rows.length, 'spot(s); daily cap', maxPlayersPerDay)

  const { data: insertedBookings, error: insertError } = await adminSupabase
    .rpc('create_bookings_for_day', {
      p_course_id: resolvedCourseId,
      p_date: bookingDate,
      p_capacity: maxPlayersPerDay,
      p_rows: rows,
    })

  if (insertError) {
    // Atomic FIFO backstop: a payment link came due for the booker or a member
    // guest between the earlier check and this reservation (e.g. a GHL webhook
    // fired mid-flight). No GHL appointment has been created yet, so there's
    // nothing to unwind — just surface who now owes.
    const pendingRace = /PENDING_PAYMENT:([0-9a-f,\-]+)/i.exec(insertError.message ?? '')
    if (pendingRace) {
      const ids = new Set(
        (pendingRace[1] ?? '').split(',').map(s => s.trim()).filter(Boolean)
      )
      const bookerBlocked = ids.has(bookerId)
      const guestNames = [...ids]
        .filter(id => id !== bookerId)
        .map(id => {
          const r = memberRowById[id]
          return r ? titleCaseName(`${r.first_name} ${r.last_name}`.trim()) : 'A player'
        })
      let error: string
      if (guestNames.length === 0) {
        // Only the booker owes.
        error = 'A payment just came due on one of your bookings. Please pay it before booking again.'
      } else {
        const list =
          guestNames.length === 1
            ? guestNames[0]
            : `${guestNames.slice(0, -1).join(', ')} and ${guestNames[guestNames.length - 1]}`
        const verb = guestNames.length === 1 ? 'has' : 'have'
        error = bookerBlocked
          ? `A payment just came due for you and ${list}. Please resolve it and try again.`
          : `${list} just ${verb} a payment due on an existing booking. Please remove them and try again.`
      }
      return NextResponse.json({ error, blockedMemberIds: [...ids] }, { status: 409 })
    }

    const dayFull = /DAY_FULL:(\d+)/.exec(insertError.message ?? '')
    if (dayFull) {
      const seatsRemaining = parseInt(dayFull[1] ?? '0', 10)
      return NextResponse.json(
        {
          error: seatsRemaining > 0
            ? `Only ${seatsRemaining} spot${seatsRemaining === 1 ? '' : 's'} left for this date — please reduce your group or pick another day.`
            : 'This day is fully booked. Please pick another day.',
          seatsRemaining,
        },
        { status: 409 }
      )
    }

    // A curated (custom) tee time filled up — or the admin lowered its seats —
    // between the member loading availability and submitting. The slot's live
    // remaining seats are in the error so the client can prompt an adjustment.
    const slotFull = /SLOT_FULL:(\d{2}:\d{2}):(\d+)/.exec(insertError.message ?? '')
    if (slotFull) {
      const seatsRemaining = parseInt(slotFull[2] ?? '0', 10)
      return NextResponse.json(
        {
          error: seatsRemaining > 0
            ? `Only ${seatsRemaining} spot${seatsRemaining === 1 ? '' : 's'} left for this tee time — please reduce your group or pick another slot.`
            : 'This tee time just filled up. Please pick another slot.',
          seatsRemaining,
        },
        { status: 409 }
      )
    }
    console.error('[booking/create] Slot reservation failed:', insertError)
    return NextResponse.json(
      { error: 'Failed to create booking records', detail: insertError.message },
      { status: 500 }
    )
  }

  if (!insertedBookings?.length) {
    return NextResponse.json({ error: 'Failed to create booking records' }, { status: 500 })
  }

  type InsertedBooking = {
    id: string
    guest_name: string | null
    player_member_id: string | null
    ghl_booking_id: string | null
    additional_players: AdditionalPlayer[] | null
    paid_by_booker: boolean | null
  }
  const created = insertedBookings as InsertedBooking[]
  console.log('[booking/create] Reserved bookings:', created.map(b => b.id))
  // Read before provisioning links each guest to an account, after which their
  // row looks like a member's — the client needs it to stop offering a second.
  const nonMemberSeatIds = new Set(created.filter(b => b.guest_name && !b.player_member_id).map(b => b.id))

  // Step 3: Now that the seats are reserved, create GHL appointments and
  // backfill ghl_booking_id. The primary booker's appointment MUST succeed —
  // if it fails we release the reservation by deleting the reserved rows.
  const primaryBooking = created.find(b => b.guest_name === null && b.player_member_id === null) ?? created[0]
  if (!primaryBooking) {
    return NextResponse.json({ error: 'Failed to create booking records' }, { status: 500 })
  }

  let primaryGhlId: string
  try {
    primaryGhlId = await createBooking({
      ...bookingParams,
      contact: {
        id: member.ghl_contact_id,
        email: member.email,
        phone: member.phone ?? null,
      },
    })
  } catch (err) {
    console.error('[booking/create] GHL appointment failed, releasing reservation:', String(err))
    await adminSupabase.from('bookings').delete().in('id', created.map(b => b.id))
    return NextResponse.json(
      { error: 'Failed to create appointment in GHL. Please try again.', detail: String(err) },
      { status: 502 }
    )
  }

  await adminSupabase.from('bookings').update({ ghl_booking_id: primaryGhlId }).eq('id', primaryBooking.id)
  primaryBooking.ghl_booking_id = primaryGhlId
  console.log('[booking/create] GHL appointment created for primary:', primaryGhlId)

  // Guest appointments are non-fatal — a failure just leaves that row without a
  // GHL appointment, the same as before. Only the booker's is allowed to sink
  // the booking.
  await Promise.all(
    created
      .filter(b => b.id !== primaryBooking.id)
      .map(async (b) => {
        // Branch on what the row IS, not on whether a contact id turned up:
        // a member guest with no ghl_contact_id must be skipped, never
        // provisioned, or we'd mint a second GHL contact for someone who
        // already has one.
        let contactId: string
        let email: string
        let phone: string | null

        if (b.player_member_id) {
          const memberRow = memberRowById[b.player_member_id]
          if (!memberRow?.ghl_contact_id) return
          contactId = memberRow.ghl_contact_id
          email = memberRow.email
          phone = memberRow.phone ?? null
        } else {
          const guest = b.additional_players?.[0]
          if (!guest?.email) return
          let provisioned: ProvisionedGuest
          try {
            // Creates the GHL contact, tags it for access, and makes the
            // member row — the work the admin Setup button used to do.
            provisioned = await provisionNonMemberGuest(guest, adminSupabase)
          } catch (err) {
            console.warn('[booking/create] Non-member setup failed (non-fatal):', guest.email, String(err))
            return
          }
          contactId = provisioned.contactId
          email = guest.email
          phone = guest.mobile || null
          // Hand them their own round. They have an account now, so this row is
          // theirs to open when they sign in rather than a name on the booker's
          // list — see linkGuestToMember. Outside the catch above, which is for
          // "there is no contact, so there is no appointment": a seat nobody is
          // linked to is still a seat, and the backfill catches it.
          if (provisioned.memberId) {
            await linkGuestToMember(adminSupabase, {
              bookingId: b.id,
              guest,
              memberId: provisioned.memberId,
            })
            b.player_member_id = provisioned.memberId // reflected into the response
          }
        }

        try {
          const ghlId = await createBooking({
            ...bookingParams,
            contact: { id: contactId, email, phone },
          })
          await adminSupabase.from('bookings').update({ ghl_booking_id: ghlId }).eq('id', b.id)
          b.ghl_booking_id = ghlId // reflect into the response payload (same array ref)
          console.log('[booking/create] GHL appointment created for guest:', email, ghlId)
        } catch (err) {
          console.warn('[booking/create] Guest GHL appointment failed (non-fatal):', email, String(err))
        }
      })
  )

  // The venue's playing host goes out with the day's first foursome — this one,
  // when it's the first booked that day. Awaited so it isn't cut off when the
  // response is sent; it never fails the booking. A host who is on this booking
  // already (booked it, or was added) is recognised there and not seated twice.
  // See @/lib/bookings/playing-host.
  const hostSeat = await seatPlayingHost(adminSupabase, {
    courseId: resolvedCourseId,
    hostMemberId: course?.playing_host_member_id,
    bookingDate,
    teeTime: timeNormalized,
    capacity: maxPlayersPerDay,
    appointment: bookingParams,
  })

  const primaryBookingId = primaryBooking.id

  const displayDate = format(new Date(`${bookingDate}T12:00:00`), 'EEEE, MMMM d')

  // Invite every added player who has an account by now — fellow members, and
  // non-member guests provisioned above. Each invitation is its own row's, since
  // it says who's paying for that seat and opens that row's answer screen.
  void sendBookingInvitations(
    created.filter(b => b.id !== primaryBooking.id),
    {
      bookerFirstName: member.first_name,
      eventName: courseForResponse?.name ?? eventCourseName,
      displayDate,
      displayTime: formatTeeTime(timeNormalized),
    },
  )

  console.log('[booking/create] Success, primaryBookingId:', primaryBookingId)

  // Usage tracking — not awaited, and never allowed to affect the booking.
  void logActivity({
    memberId: member.id,
    action: 'booking_created',
    courseId: resolvedCourseId,
    targetId: primaryBookingId,
    targetLabel: courseForResponse?.name ?? null,
    path: '/book',
    metadata: { players: 1 + rawExtraPlayers.length, bookingDate, ...(bookedByAdminId ? { bookedByAdminId } : {}) },
  })

  // The round, for the "Add to your calendar" links in the member's email.
  const roundCalendar = roundCalendarEntry({
    uid: `booking-${primaryBookingId}`,
    venue: courseForResponse?.name ?? eventCourseName,
    date: bookingDate,
    teeTime: timeNormalized,
    timezone: eventTimezone,
    address: eventAddress,
    durationMins: eventDurationMinutes,
  })

  // A member an admin booked for hears about it — the round is on their
  // account, and nothing else would tell them.
  if (bookedByAdminId) {
    void notifyMember(
      bookerId,
      {
        ...NotificationTemplates.bookingMadeForYou(
          courseForResponse?.name ?? eventCourseName,
          displayDate,
          formatTeeTime(timeNormalized),
        ),
        calendar: roundCalendar,
      },
    ).catch(() => {})
  }

  // The booking confirmations, member and admins. GHL used to send both from
  // the appointment, and its templates arrived with the venue, date and tee
  // time blank; createBooking now tells GHL not to. Email only, not notify*:
  // the member is looking at the confirmation screen as this sends, and admins
  // never had a push for every booking — this replaces two emails like for like.
  // Never awaited for its result and never fails the booking.
  const playerNames = [
    nameOrEmail(`${member.first_name ?? ''} ${member.last_name ?? ''}`, member.email),
    ...memberPlayers.map((p) => {
      const row = p.memberId ? memberRowById[p.memberId] : undefined
      return row
        ? nameOrEmail(`${row.first_name ?? ''} ${row.last_name ?? ''}`, row.email)
        : nameOrEmail([p.firstName, p.lastName].filter(Boolean).join(' '), p.email)
    }),
    ...nonMemberPlayers.map((p) =>
      nameOrEmail([p.firstName, p.lastName].filter(Boolean).join(' '), p.email),
    ),
  ].filter(Boolean)
  const venueName = courseForResponse?.name ?? eventCourseName
  const teeTimeLabel = formatTeeTime(timeNormalized)
  const payAtClub = paymentMethod === PAY_AT_CLUB
  if (!bookedByAdminId) {
    void kept(sendEmailToMember(
      bookerId,
      {
        ...NotificationTemplates.bookingConfirmed(venueName, displayDate, teeTimeLabel, {
          players: playerNames,
          address: eventAddress,
          payAtClub,
        }),
        calendar: roundCalendar,
      },
    )).catch(() => {})
  }
  void kept(sendEmailToAdmins(
    NotificationTemplates.bookingCreatedForAdmins(
      playerNames[0] ?? member.email,
      venueName,
      displayDate,
      teeTimeLabel,
      { players: playerNames, payAtClub, bookedByAdmin: !!bookedByAdminId },
    ),
  )).catch(() => {})

  // Availability was checked against the course's GHL calendar before any of
  // this ran, so there is nothing left to confirm — the round opens with
  // payment due.
  const message = 'Booking confirmed. Payment is due to secure your spot.'

  // Echo the resolved course onto each row so the client's optimistic prepend
  // renders the real course name (the RPC returns raw rows with no join).
  const bookingsWithCourse = Array.isArray(insertedBookings) && courseForResponse
    ? insertedBookings.map((b: Record<string, unknown>) => ({
        ...b,
        // The host booked this themselves and it became their free Host seat
        // after the insert — the confirmation must say so, not quote a price.
        ...(hostSeat && hostSeat.id === b.id ? hostSeat : {}),
        course: courseForResponse,
        non_member_guest: nonMemberSeatIds.has(b.id as string),
      }))
    : insertedBookings

  // Whether the confirmation asks about the group table after golf — only on a
  // day with more than one foursome. Read after the insert, so this booking's
  // own tee time is among those counted. See @/lib/bookings/group-table.
  const groupTable = await dayHasGroupTable(adminSupabase, course as Course | null, bookingDate, eventTimezone)

  return NextResponse.json({
    bookingId: primaryBookingId,
    bookings: bookingsWithCourse,
    message,
    groupTable,
  })
}

/**
 * Tee times on the venue's day — booked ones from our rows (a full tee time is
 * gone from GHL's free slots), open ones from the calendar — and whether that
 * makes it a group-table day.
 *
 * Fails open: if either read fails the question is asked. Asking on a day that
 * didn't need it costs a checkbox; not asking on one that did loses the RSVP.
 */
async function dayHasGroupTable(
  admin: ReturnType<typeof createAdminClient>,
  course: Course | null,
  date: string,
  timezone: string,
): Promise<boolean> {
  if (!course) return true
  try {
    const [{ data: booked, error }, open] = await Promise.all([
      admin
        .from('bookings')
        .select('tee_time')
        .eq('course_id', course.id)
        .eq('booking_date', date)
        .not('status', 'in', NON_HOLDING_STATUSES),
      slotsForDate(admin, course, date),
    ])
    if (error) return true
    const bookedTimes = (booked ?? []).map(r => String(r.tee_time ?? ''))
    const openTimes = open.map(s => formatInTimeZone(new Date(s.startTime), timezone, 'HH:mm:ss'))
    return offersGroupTable(teeTimesOnDay(bookedTimes, openTimes))
  } catch (err) {
    console.error('[booking/create] Could not count the day\'s tee times:', String(err))
    return true
  }
}
