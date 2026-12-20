// Reads the calendar's side of the tee sheet sync. Server-only (service role).
//
// Any read that fails throws. Planning from part of the calendar would read
// players as not signed up.

import type { createAdminClient } from '@/lib/supabase-server'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { memberSheetName } from './names'
import { planSync, venueNow, type AppEvent, type AppRegistration, type SheetReservation, type SyncPlan } from './plan'

type AdminClient = ReturnType<typeof createAdminClient>

// Supabase returns at most 1000 rows; 50 events of sign-ups stay well inside.
const CHUNK = 50
const MAX_ROWS = 1000

export interface SheetVenue {
  id: string
  name: string
  timezone: string
  leadHostId: string | null
}

function chunks<T>(list: readonly T[], size = CHUNK): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

function must<T>(res: { data: unknown; error: { message: string } | null }, what: string): T[] {
  if (res.error) throw new Error(`${what}: ${res.error.message}`)
  const rows = (res.data ?? []) as T[]
  if (rows.length >= MAX_ROWS) throw new Error(`${what}: too many rows to read in one go`)
  return rows
}

/**
 * The venue whose tee sheet is synced (`courses.tee_sheet_synced`: Aviara), and
 * its lead host, who is slot 1 of every reservation there. There's one today;
 * with a second, the extension will have to say whose sheet it reads, so more
 * than one is refused rather than guessed at.
 */
export async function loadSheetVenue(admin: AdminClient): Promise<SheetVenue | null> {
  const venues = must<{ id: string; name: string; timezone: string | null; lead_host_member_id: string | null }>(
    await admin.from('courses').select('id, name, timezone, lead_host_member_id').eq('tee_sheet_synced', true),
    'venue',
  )
  if (venues.length > 1) throw new Error('More than one venue has its tee sheet synced: the sync handles one.')
  const venue = venues[0]
  return venue
    ? { id: venue.id, name: venue.name, timezone: venue.timezone || AVIARA_TIMEZONE, leadHostId: venue.lead_host_member_id }
    : null
}

/** What to change on the club's sheet, given what it says now. */
export async function buildPlan(
  admin: AdminClient,
  venue: SheetVenue,
  reservations: readonly SheetReservation[],
  now: Date = new Date(),
): Promise<SyncPlan> {
  const clock = venueNow(now, venue.timezone)
  const events = must<AppEvent>(
    await admin
      .from('events')
      .select('id, event_date, tee_time, actual_tee_time, foursomes, host_member_id, status')
      .eq('course_id', venue.id)
      .gte('event_date', clock.date)
      .limit(MAX_ROWS),
    'events',
  )

  const registrations: AppRegistration[] = []
  for (const ids of chunks(events.map(e => e.id))) {
    registrations.push(...must<AppRegistration>(
      await admin
        .from('event_registrations')
        .select('event_id, member_id, guests, guest_names, guests_requested, status, awaiting_confirmation')
        .in('event_id', ids)
        .order('joined_at'),
      'sign-ups',
    ))
  }

  const memberIds = [...new Set([
    ...registrations.map(r => r.member_id),
    ...events.map(e => e.host_member_id).filter((id): id is string => !!id),
  ])]
  const names = new Map<string, string | null>()
  for (const ids of chunks(memberIds, 100)) {
    must<{ id: string; first_name: string | null; last_name: string | null }>(
      await admin.from('members').select('id, first_name, last_name').in('id', ids),
      'members',
    ).forEach(m => names.set(m.id, memberSheetName(m.first_name, m.last_name)))
  }

  return planSync({
    reservations,
    events,
    registrations,
    nameOf: id => names.get(id) ?? null,
    leadHostId: venue.leadHostId,
    now: clock,
  })
}
