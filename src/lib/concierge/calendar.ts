// Loads what the concierge reads: every scheduled event from today on, its
// sign-ups and the names of the people in them. Server-only; the formatting
// is ./digest (pure).

import type { createAdminClient } from '@/lib/supabase-server'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { memberNames } from '@/lib/events/manage'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import type { EventRow } from '@/lib/events/rules'
import { guestPolicy, guestRule } from '@/lib/events/guests'
import { guestVenue } from '@/lib/events/join'
import { calendarDigest, type DigestEvent, type DigestRegistration } from './digest'
import { visibleEvents } from '@/lib/hosts/restrictions'
import { loadViewerRestrictions } from '@/lib/hosts/restrictions-store'

interface VenueRow {
  id: string
  name: string
  city: string | null
  timezone: string | null
  booking_window_days: number | null
  allow_non_member_guests: boolean | null
  max_non_member_guests: number | null
  tee_sheet_synced: boolean | null
  community: { name: string; slug: string } | null
}

type AdminClient = ReturnType<typeof createAdminClient>

/** How far ahead the concierge reads. Past the longest booking window (Aviara's 60 days). */
export const CONCIERGE_HORIZON_DAYS = 120

function addDays(date: string, days: number): string {
  return new Date(Date.parse(`${date}T00:00:00Z`) + days * 864e5).toISOString().slice(0, 10)
}

export async function loadCalendarDigest(
  admin: AdminClient,
  asker: { id: string; name: string },
): Promise<string> {
  const today = todayAtVenue(AVIARA_TIMEZONE)
  const { data: events, error } = await admin
    .from('events')
    .select('id, course_id, event_date, tee_time, actual_tee_time, foursomes, price, host_member_id, confirmed_with_course')
    .eq('status', 'scheduled')
    .gte('event_date', today)
    .lte('event_date', addDays(today, CONCIERGE_HORIZON_DAYS))
    .order('event_date')
  if (error) throw new Error(`events: ${error.message}`)
  // Not a host's events the asker was restricted from (src/lib/hosts/restrictions.ts).
  const viewer = await loadViewerRestrictions(admin, asker.id, false)
  const list = visibleEvents((events ?? []) as (Pick<EventRow, 'id' | 'course_id' | 'event_date' | 'tee_time' | 'actual_tee_time' | 'foursomes' | 'price' | 'host_member_id' | 'confirmed_with_course'>)[], viewer)

  const courseIds = [...new Set(list.map(e => e.course_id))]
  const eventIds = list.map(e => e.id)
  const [courses, regs] = await Promise.all([
    courseIds.length
      ? admin.from('courses').select('id, name, city, timezone, booking_window_days, allow_non_member_guests, max_non_member_guests, tee_sheet_synced, community:communities!courses_community_id_fkey(name, slug)').in('id', courseIds)
      : Promise.resolve({ data: [], error: null }),
    eventIds.length
      ? admin
          .from('event_registrations')
          .select('event_id, member_id, guests, status, awaiting_confirmation')
          .in('event_id', eventIds)
          .neq('status', 'cancelled')
      : Promise.resolve({ data: [], error: null }),
  ])
  if (courses.error) throw new Error(`courses: ${courses.error.message}`)
  if (regs.error) throw new Error(`registrations: ${regs.error.message}`)

  const courseById = new Map(
    ((courses.data ?? []) as unknown as VenueRow[])
      .map(c => [c.id, c]),
  )
  const registrations = (regs.data ?? []) as DigestRegistration[]

  const digestEvents: DigestEvent[] = list.map(e => {
    const c = courseById.get(e.course_id)
    const venueToday = todayAtVenue(c?.timezone || AVIARA_TIMEZONE)
    return {
      ...e,
      venue: c?.name ?? 'a LinkUp venue',
      city: c?.city ?? null,
      community: c?.community?.name ?? null,
      guestRule: guestRule(guestPolicy(e, guestVenue(c))),
      joinableUntil: addDays(venueToday, c?.booking_window_days ?? 60),
    }
  })

  const people = new Set<string>()
  list.forEach(e => e.host_member_id && people.add(e.host_member_id))
  registrations.forEach(r => r.status === 'joined' && people.add(r.member_id))
  const names = await memberNames(admin, [...people])

  return calendarDigest({
    today,
    askerId: asker.id,
    askerName: asker.name,
    events: digestEvents,
    registrations,
    names,
  })
}
