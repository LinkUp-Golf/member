export const dynamic = 'force-dynamic'

// GET  /api/calendar/manage?from=YYYY-MM-DD&to=YYYY-MM-DD
//   The events this member may manage in that range (admins: all; a Captain:
//   their community's venues; a Host: their approved venues), with slots taken
//   and waitlist counts, plus the venues they may post at and who may host at
//   each.
// POST /api/calendar/manage
//   { kind: 'single', course_id, event_date, tee_time, foursomes, price, host_member_id, notes }
//   { kind: 'series', course_id, start_date, end_date, weekdays, tee_time, foursomes, price, host_member_id, confirmed_until }
//   Creates one event, or one per date of a repeating series (dates already
//   holding that event, or that would pass the venue's daily cap, are skipped
//   and reported).
//
// Rules: src/lib/communities/permissions.ts, src/lib/events/*.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { loadActor } from '@/lib/communities/actor'
import { canManageEventsAt } from '@/lib/communities/permissions'
import { exceedsDailyCap, parseEventInput, parseTime } from '@/lib/events/input'
import { captainHosts, hostOptionsByVenue, manageableVenues, memberNames, postedSlotsByDate } from '@/lib/events/manage'
import { takenSlots, totalSlots, type EventRow, type RegistrationRow } from '@/lib/events/rules'
import { planSeries, seriesProblem } from '@/lib/events/series'
import { logger } from '@/lib/logger'
import type { AuthContext } from '@/lib/auth/types'

type ListedReg = Pick<RegistrationRow, 'member_id' | 'guests' | 'status' | 'awaiting_confirmation'> & { event_id: string; guest_names: string[] | null }

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/

export const GET = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const admin = createAdminClient()
  const actor = await loadActor(admin, ctx.memberId, ctx.isAdmin)
  const venues = await manageableVenues(admin, actor)
  if (venues.length === 0) return NextResponse.json({ error: 'You don’t manage any venues.' }, { status: 403 })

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
    ? await admin.from('event_registrations').select('event_id, member_id, guests, guest_names, status, awaiting_confirmation').in('event_id', ids).order('joined_at')
    : { data: [] as ListedReg[] }

  const regsByEvent = new Map<string, ListedReg[]>()
  for (const r of (regs ?? []) as ListedReg[]) {
    const list = regsByEvent.get(r.event_id) ?? []
    list.push(r)
    regsByEvent.set(r.event_id, list)
  }

  const hostOptions = await hostOptionsByVenue(admin, venues)
  const hostIds = [...new Set((events ?? []).map(e => e.host_member_id).filter((h): h is string => !!h))]
  const playerIds = ((regs ?? []) as ListedReg[]).filter(r => r.status !== 'cancelled').map(r => r.member_id)
  const allIds = [...new Set([...hostIds, ...playerIds])]
  const names = new Map<string, string>()
  for (let i = 0; i < allIds.length; i += 100) (await memberNames(admin, allIds.slice(i, i + 100))).forEach((v, k) => names.set(k, v))
  // Who a new event starts with: the Captain at theirs, else the only host there is.
  const captains = await captainHosts(admin)
  const captainIds = new Set(captains.values())
  const defaultHosts = Object.fromEntries(venues.map(v => {
    const others = (hostOptions[v.id] ?? []).filter(p => !captainIds.has(p.id))
    return [v.id, captains.get(v.id) ?? (others.length === 1 ? others[0]?.id ?? '' : '')]
  }))
  const venueName = new Map(venues.map(v => [v.id, v.name]))

  return NextResponse.json({
    from,
    to,
    events: (events ?? []).map(e => {
      const list = regsByEvent.get(e.id) ?? []
      return {
        ...e,
        venue_name: venueName.get(e.course_id) ?? '',
        host_name: e.host_member_id ? names.get(e.host_member_id) ?? 'Member' : null,
        slots_total: totalSlots(e as EventRow),
        slots_taken: takenSlots(e as EventRow, list),
        waitlisted: list.filter(r => r.status === 'waitlisted').length,
        players: list
          .filter(r => r.status !== 'cancelled' && r.member_id !== e.host_member_id)
          .map(r => ({
            name: names.get(r.member_id) ?? 'Member',
            guests: Array.from({ length: Math.max(0, r.guests) }, (_, n) => r.guest_names?.[n] || 'Guest'),
            waitlisted: r.status === 'waitlisted',
            tentative: !!r.awaiting_confirmation,
          })),
        // Late requests (under 72 hours out) waiting on an admin's answer.
        to_confirm: list.filter(r => r.status === 'joined' && r.awaiting_confirmation).length,
      }
    }),
    venues: venues.map(v => ({ id: v.id, name: v.name, max_players_per_day: v.max_players_per_day })),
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
    .select('id, community_id, max_players_per_day')
    .eq('id', courseId)
    .maybeSingle()
  if (!venue) return NextResponse.json({ error: 'Pick a venue.' }, { status: 400 })
  if (!canManageEventsAt(actor, venue)) {
    return NextResponse.json({ error: 'You can’t post events at this venue.' }, { status: 403 })
  }
  const cap = venue.max_players_per_day ?? 15

  // ---- One event ---------------------------------------------
  if (body.kind !== 'series') {
    const parsed = parseEventInput(body)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    const posted = await postedSlotsByDate(admin, courseId, [parsed.value.event_date])
    if (exceedsDailyCap(posted.get(parsed.value.event_date) ?? 0, parsed.value.foursomes, cap)) {
      return NextResponse.json({ error: `That would pass this venue’s limit of ${cap} players a day.` }, { status: 409 })
    }
    // An event can be created already confirmed with the course (Greg), with
    // the club's actual tee time if it differs from the posted one.
    const confirmed = body.confirmed_with_course === true
    const actual = body.actual_tee_time ? parseTime(body.actual_tee_time) : null
    if (body.actual_tee_time && !actual) return NextResponse.json({ error: 'Enter the actual tee time.' }, { status: 400 })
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
      bad_foursomes: 'Foursomes must be a whole number from 1 to 20.',
      bad_price: 'Enter the price as a number, or leave it blank.',
    }
    return NextResponse.json({ error: messages[problem] }, { status: 400 })
  }

  const { data: existing } = await admin
    .from('events')
    .select('event_date, tee_time')
    .eq('course_id', courseId)
    .eq('status', 'scheduled')
    .gte('event_date', request.startDate)
    .lte('event_date', request.endDate)
  const planned = planSeries(request, new Set((existing ?? []).map(e => `${e.event_date} ${e.tee_time}`)))
  const posted = await postedSlotsByDate(admin, courseId, planned.map(p => p.event_date))
  const fits = planned.filter(p => !exceedsDailyCap(posted.get(p.event_date) ?? 0, p.foursomes, cap))
  const overCap = planned.filter(p => !fits.includes(p)).map(p => p.event_date)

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
  if (fits.length) {
    const { data, error } = await admin
      .from('events')
      .insert(fits.map(p => ({ ...p, series_id: series.id, created_by: ctx.memberId })))
      .select('id, event_date')
    if (error) {
      logger.error('events: series insert failed', { action: 'events.series', errorMessage: error.message })
      return NextResponse.json({ error: error.message }, { status: 500 })
    }
    created = data ?? []
  }

  return NextResponse.json({ created, skipped: { already_posted: planSeries(request).length - planned.length, over_daily_cap: overCap } })
})
