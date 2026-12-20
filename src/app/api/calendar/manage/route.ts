export const dynamic = 'force-dynamic'

// GET  /api/calendar/manage?from=YYYY-MM-DD&to=YYYY-MM-DD[&as=host]
//   The events this member may manage in that range (admins: all; a Host:
//   their approved venues), with slots taken
//   and waitlist counts, plus the venues they may post at and who may host at
//   each. `as=host` is the Host's own screen (/host/events): only the venues
//   they host at, whatever else they are.
// POST /api/calendar/manage
//   { kind: 'single', course_id, event_date, tee_time, foursomes, price, host_member_id, notes }
//   { kind: 'series', course_id, start_date, end_date, weekdays, tee_time, foursomes, price, host_member_id, confirmed_until }
//   Creates one event, or one per date of a repeating series (dates already
//   holding that event are skipped and reported). There is no daily limit:
//   a venue-day holds as many foursomes as are posted, and sign-ups are
//   bounded only by each event's own slots (Greg, 2026-12-15).
//   Away from Aviara, every member gets one push, no email (noticePosted).
//
// Rules: src/lib/communities/permissions.ts, src/lib/events/*.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { loadActor } from '@/lib/communities/actor'
import { canEditEvent, canManageEventsAt, canManagePlayers, isPastForHost, namedHostProblem } from '@/lib/communities/permissions'
import { NIGHT_TEE_TIME_ERROR, isNightTeeTime, parseEventInput, parseTime } from '@/lib/events/input'
import { hostOptionsByVenue, leadHosts, manageableVenues, memberNames } from '@/lib/events/manage'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { AVIARA_TIMEZONE, DEFAULT_MAX_PLAYERS_PER_DAY } from '@/lib/constants'
import { takenSlots, totalSlots, type EventRow, type RegistrationRow } from '@/lib/events/rules'
import { announcesEvents, type PostedEvent } from '@/lib/events/announce'
import { noticePosted } from '@/lib/events/notify'
import { planSeries, seriesProblem } from '@/lib/events/series'
import { logger } from '@/lib/logger'
import type { AuthContext } from '@/lib/auth/types'

type ListedReg = Pick<RegistrationRow, 'member_id' | 'guests' | 'status' | 'awaiting_confirmation' | 'guests_requested'> & { event_id: string; guest_names: string[] | null }

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export const GET = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const admin = createAdminClient()
  const loaded = await loadActor(admin, ctx.memberId, ctx.isAdmin)
  const asHost = req.nextUrl.searchParams.get('as') === 'host'
  const actor = asHost ? { ...loaded, isAdmin: false } : loaded
  const venues = await manageableVenues(admin, actor)
  if (venues.length === 0 && !asHost) return NextResponse.json({ error: 'You don’t manage any venues.' }, { status: 403 })

  const today = new Date().toISOString().slice(0, 10)
  const fromParam = req.nextUrl.searchParams.get('from') ?? ''
  const toParam = req.nextUrl.searchParams.get('to') ?? ''
  const from = DATE_RE.test(fromParam) ? fromParam : today
  const to = DATE_RE.test(toParam) ? toParam : new Date(Date.parse(`${from}T00:00:00Z`) + 90 * 864e5).toISOString().slice(0, 10)

  const { data: events, error } = await admin
    .from('events')
    .select('*')
    .in('course_id', venues.map(v => v.id))
    .gte('event_date', from)
    .lte('event_date', to)
    .order('event_date')
    .order('tee_time')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const ids = (events ?? []).map(e => e.id as string)
  const { data: regs } = ids.length
    ? await admin.from('event_registrations').select('event_id, member_id, guests, guest_names, guests_requested, status, awaiting_confirmation').in('event_id', ids).order('joined_at')
    : { data: [] as ListedReg[] }

  const regsByEvent = new Map<string, ListedReg[]>()
  for (const r of (regs ?? []) as ListedReg[]) {
    const list = regsByEvent.get(r.event_id) ?? []
    list.push(r)
    regsByEvent.set(r.event_id, list)
  }

  const hostOptions = await hostOptionsByVenue(admin, venues)
  // A Host names only themselves.
  if (asHost) for (const id of Object.keys(hostOptions)) hostOptions[id] = (hostOptions[id] ?? []).filter(p => p.id === ctx.memberId)
  const hostIds = [...new Set((events ?? []).map(e => e.host_member_id).filter((h): h is string => !!h))]
  const playerIds = ((regs ?? []) as ListedReg[]).filter(r => r.status !== 'cancelled').map(r => r.member_id)
  const allIds = [...new Set([...hostIds, ...playerIds])]
  const names = new Map<string, string>()
  for (let i = 0; i < allIds.length; i += 100) (await memberNames(admin, allIds.slice(i, i + 100))).forEach((v, k) => names.set(k, v))
  // Who a new event starts with: the venue's lead host, else the only host there is.
  const leads = await leadHosts(admin)
  const defaultHosts = Object.fromEntries(venues.map(v => {
    if (asHost) return [v.id, ctx.memberId]
    const options = hostOptions[v.id] ?? []
    return [v.id, leads.get(v.id) ?? (options.length === 1 ? options[0]?.id ?? '' : '')]
  }))
  const venueById = new Map(venues.map(v => [v.id, v]))

  return NextResponse.json({
    from,
    to,
    me: ctx.memberId,
    events: (events ?? []).map(e => {
      const venue = venueById.get(e.course_id)
      const list = regsByEvent.get(e.id) ?? []
      return {
        ...e,
        venue_name: venue?.name ?? '',
        can_edit: !!venue && canEditEvent(actor, venue, e as EventRow) && !isPastForHost(actor, e.event_date, todayAtVenue(venue.timezone || AVIARA_TIMEZONE)),
        can_manage_players: !!venue && canManagePlayers(actor),
        host_name: e.host_member_id ? names.get(e.host_member_id) ?? 'Member' : null,
        slots_total: totalSlots(e as EventRow),
        slots_taken: takenSlots(e as EventRow, list),
        waitlisted: list.filter(r => r.status === 'waitlisted').length,
        players: list
          .filter(r => r.status !== 'cancelled' && r.member_id !== e.host_member_id)
          .map(r => ({
            member_id: r.member_id,
            name: names.get(r.member_id) ?? 'Member',
            guests: Array.from({ length: Math.max(0, r.guests) }, (_, n) => r.guest_names?.[n] || 'Guest'),
            // The last this many guests wait on the host's or an admin's approval.
            guests_requested: r.status === 'joined' ? r.guests_requested ?? 0 : 0,
            waitlisted: r.status === 'waitlisted',
            tentative: !!r.awaiting_confirmation,
          })),
        // Late requests (under 72 hours out) waiting on an admin's answer.
        to_confirm: list.filter(r => r.status === 'joined' && r.awaiting_confirmation).length,
      }
    }),
    venues: venues.map(v => ({ id: v.id, name: v.name, max_players_per_day: v.max_players_per_day, announces: announcesEvents(v) })),
    hostOptions,
    defaultHosts,
  })
})

export const POST = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const admin = createAdminClient()
  const actor = await loadActor(admin, ctx.memberId, ctx.isAdmin)

  const courseId = typeof body.course_id === 'string' ? body.course_id : ''
  const { data: venue } = await admin
    .from('courses')
    .select('id, name, community_id, timezone, max_players_per_day, approval_status')
    .eq('id', courseId)
    .maybeSingle()
  if (!venue) return NextResponse.json({ error: 'Pick a venue.' }, { status: 400 })
  if (!canManageEventsAt(actor, venue)) {
    return NextResponse.json({ error: 'You can’t post events at this venue.' }, { status: 403 })
  }
  // A club that isn't set up yet has no members' side to post to.
  if (venue.approval_status !== 'active') return NextResponse.json({ error: 'That venue isn’t set up yet.' }, { status: 409 })
  const today = todayAtVenue(venue.timezone || AVIARA_TIMEZONE)
  const allowedHosts = ((await hostOptionsByVenue(admin, [{ ...venue, max_players_per_day: venue.max_players_per_day ?? DEFAULT_MAX_PLAYERS_PER_DAY }]))[venue.id] ?? []).map(p => p.id)

  // ---- One event ---------------------------------------------
  if (body.kind !== 'series') {
    const parsed = parseEventInput(body)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    if (isPastForHost(actor, parsed.value.event_date, today)) return NextResponse.json({ error: 'That date has passed.' }, { status: 400 })
    const hostProblem = namedHostProblem(actor, parsed.value.host_member_id, allowedHosts)
    if (hostProblem) return NextResponse.json({ error: hostProblem }, { status: 403 })
    // An event can be created already confirmed with the course (Greg), with
    // the club's actual tee time if it differs from the posted one.
    const confirmed = body.confirmed_with_course === true
    const actual = body.actual_tee_time ? parseTime(body.actual_tee_time) : null
    if (body.actual_tee_time && !actual) return NextResponse.json({ error: 'Enter the actual tee time.' }, { status: 400 })
    if (actual && isNightTeeTime(actual)) return NextResponse.json({ error: NIGHT_TEE_TIME_ERROR }, { status: 400 })
    const { data, error } = await admin
      .from('events')
      .insert({
        ...parsed.value,
        actual_tee_time: actual,
        confirmed_with_course: confirmed,
        confirmed_at: confirmed ? new Date().toISOString() : null,
        confirmed_by: confirmed ? ctx.memberId : null,
        created_by: ctx.memberId,
      })
      .select('*')
      .single()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    void noticePosted(admin, [data as PostedEvent])
    return NextResponse.json({ created: [data], skipped: [] })
  }

  // ---- A repeating series -------------------------------------
  const teeTime = parseTime(body.tee_time)
  const weekdays = Array.isArray(body.weekdays) ? body.weekdays.map(Number).filter(n => n >= 1 && n <= 7) : []
  const price = body.price === '' || body.price === null || body.price === undefined ? null : Number(body.price)
  const host = typeof body.host_member_id === 'string' && body.host_member_id ? body.host_member_id : null
  const request = {
    courseId,
    startDate: String(body.start_date ?? ''),
    endDate: String(body.end_date ?? ''),
    weekdays,
    teeTime: teeTime ?? '',
    foursomes: Number(body.foursomes),
    price,
    hostMemberId: host,
    confirmedUntil: typeof body.confirmed_until === 'string' && body.confirmed_until ? body.confirmed_until : null,
  }
  const problem = seriesProblem(request)
  if (problem) {
    const messages: Record<string, string> = {
      bad_dates: 'Pick a start and end date.',
      end_before_start: 'The end date is before the start date.',
      too_long: 'That’s more than two years of events. Use a shorter range.',
      bad_tee_time: 'Enter a tee time.',
      night_tee_time: NIGHT_TEE_TIME_ERROR,
      bad_foursomes: 'Foursomes must be a whole number from 1 to 20.',
      bad_price: 'Enter the price as a number, or leave it blank.',
    }
    return NextResponse.json({ error: messages[problem] }, { status: 400 })
  }
  if (isPastForHost(actor, request.startDate, today)) return NextResponse.json({ error: 'That date has passed.' }, { status: 400 })
  const seriesHostProblem = namedHostProblem(actor, host, allowedHosts)
  if (seriesHostProblem) return NextResponse.json({ error: seriesHostProblem }, { status: 403 })

  const { data: existing } = await admin
    .from('events')
    .select('event_date, tee_time')
    .eq('course_id', courseId)
    .eq('status', 'scheduled')
    .gte('event_date', request.startDate)
    .lte('event_date', request.endDate)
  const planned = planSeries(request, new Set((existing ?? []).map(e => `${e.event_date} ${e.tee_time}`)))

  const { data: series, error: seriesError } = await admin
    .from('event_series')
    .insert({
      course_id: courseId,
      start_date: request.startDate,
      end_date: request.endDate,
      weekdays: weekdays.length ? weekdays : [1, 2, 3, 4, 5, 6, 7],
      tee_time: teeTime,
      foursomes: request.foursomes,
      price,
      host_member_id: host,
      confirmed_until: request.confirmedUntil,
      created_by: ctx.memberId,
    })
    .select('id')
    .single()
  if (seriesError) return NextResponse.json({ error: seriesError.message }, { status: 500 })

  let created: unknown[] = []
  if (planned.length) {
    const { data, error } = await admin
      .from('events')
      .insert(planned.map(p => ({ ...p, series_id: series.id, created_by: ctx.memberId })))
      .select('id, course_id, event_date, tee_time, actual_tee_time, host_member_id')
    if (error) {
      logger.error('events: series insert failed', { action: 'events.series', errorMessage: error.message })
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    created = data ?? []
    void noticePosted(admin, (data ?? []) as PostedEvent[])
  }

  return NextResponse.json({ created, skipped: { already_posted: planSeries(request).length - planned.length } })
})
