// Reads the tee sheet to-do list, and ticks changes off it. Server-only
// (service role), behind withAdminAuth or the cron secret.
//
// Any read that fails throws. A list missing part of what it was built from
// would look like a list with nothing left to do, which is the one thing it
// must never do.

import type { createAdminClient } from '@/lib/supabase-server'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import {
  sheetName,
  teeSheetGroups,
  type SheetEntry,
  type SheetEvent,
  type SheetGroup,
  type SheetItem,
  type SheetRegistration,
} from './todo'

type AdminClient = ReturnType<typeof createAdminClient>

const EVENT_COLUMNS = 'id, event_date, tee_time, actual_tee_time, foursomes, host_member_id, status'
const ENTRY_COLUMNS = 'event_id, person_key, name, event_date, tee_time'
// Supabase returns at most 1000 rows; 50 events of sign-ups stay well inside.
const CHUNK = 50
const MAX_ROWS = 1000

export interface SheetVenue {
  course_id: string
  name: string
  timezone: string
  groups: SheetGroup[]
}

function chunks<T>(list: readonly T[], size = CHUNK): T[][] {
  const out: T[][] = []
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size))
  return out
}

function must<T>(res: { data: T[] | null; error: { message: string } | null }, what: string): T[] {
  if (res.error) throw new Error(`${what}: ${res.error.message}`)
  const rows = res.data ?? []
  if (rows.length >= MAX_ROWS) throw new Error(`${what}: too many rows to read in one go`)
  return rows
}

/** Every Captain venue's list. One today: Aviara. */
export async function loadTeeSheets(admin: AdminClient, now: Date = new Date()): Promise<SheetVenue[]> {
  const communities = must(
    await admin.from('communities').select('captain_member_id, captain_venue_id').eq('active', true).not('captain_venue_id', 'is', null),
    'communities',
  ) as { captain_member_id: string | null; captain_venue_id: string }[]
  if (!communities.length) return []

  const venues = must(
    await admin.from('courses').select('id, name, timezone').in('id', communities.map(c => c.captain_venue_id)),
    'venues',
  ) as { id: string; name: string; timezone: string | null }[]

  // An entry whose event is gone, or left for a venue with no list, belongs to
  // whichever venue is read first; with one venue, its own.
  const claimed = new Set<string>()
  const out: SheetVenue[] = []
  for (const venue of venues) {
    const timezone = venue.timezone || AVIARA_TIMEZONE
    const captainId = communities.find(c => c.captain_venue_id === venue.id)?.captain_member_id ?? null
    const today = todayAtVenue(timezone, now)

    const events = must(
      await admin.from('events').select(EVENT_COLUMNS).eq('course_id', venue.id).gte('event_date', today).limit(MAX_ROWS),
      'events',
    ) as SheetEvent[]

    const registrations: SheetRegistration[] = []
    const entries = new Map<string, SheetEntry>()
    const keep = (rows: SheetEntry[]) => rows.forEach(e => entries.set(`${e.event_id}|${e.person_key}`, e))
    for (const ids of chunks(events.map(e => e.id))) {
      const [regs, ents] = await Promise.all([
        admin
          .from('event_registrations')
          .select('event_id, member_id, guests, guest_names')
          .in('event_id', ids)
          .eq('status', 'joined')
          .eq('awaiting_confirmation', false)
          .order('joined_at'),
        admin.from('tee_sheet_entries').select(ENTRY_COLUMNS).in('event_id', ids).is('removed_at', null),
      ])
      registrations.push(...(must(regs, 'sign-ups') as SheetRegistration[]))
      keep(must(ents, 'tee sheet entries') as SheetEntry[])
    }
    // Also those whose event has gone, or moved to a day already past.
    keep(must(
      await admin.from('tee_sheet_entries').select(ENTRY_COLUMNS).gte('event_date', today).is('removed_at', null).limit(MAX_ROWS),
      'tee sheet entries',
    ) as SheetEntry[])

    const memberIds = [...new Set([
      ...registrations.map(r => r.member_id),
      ...events.map(e => e.host_member_id).filter((id): id is string => !!id),
    ])]
    const names = new Map<string, string>()
    for (const ids of chunks(memberIds, 100)) {
      const rows = must(await admin.from('members').select('id, first_name, last_name, email').in('id', ids), 'members') as
        { id: string; first_name: string | null; last_name: string | null; email: string | null }[]
      rows.forEach(m => names.set(m.id, sheetName(m.first_name, m.last_name, m.email)))
    }

    // Not those of another Captain venue's events, which are on its own list.
    const here = new Set(events.map(e => e.id))
    const orphanIds = [...new Set([...entries.values()].map(e => e.event_id))].filter(id => !here.has(id))
    const elsewhere = new Set<string>()
    for (const ids of chunks(orphanIds)) {
      const rows = must(await admin.from('events').select('id, course_id').in('id', ids), 'events') as { id: string; course_id: string }[]
      rows.forEach(r => { if (r.course_id !== venue.id && venues.some(v => v.id === r.course_id)) elsewhere.add(r.id) })
    }
    const mine = [...entries.values()].filter(e => !claimed.has(e.event_id) && !elsewhere.has(e.event_id))
    const groups = teeSheetGroups({
      events,
      registrations,
      entries: mine,
      nameOf: id => names.get(id) ?? 'Member',
      captainId,
      today,
    })
    groups.forEach(g => claimed.add(g.event_id))
    out.push({ course_id: venue.id, name: venue.name, timezone, groups })
  }

  return out
}

export type TickResult = 'done' | 'stale'

/**
 * Marks one change as made at the club. The list is worked out again first: if
 * the change is no longer on it (they cancelled while the admin was typing the
 * name) nothing is written and the caller reloads, so a tick can never hide a
 * newer change.
 */
export async function tickItem(admin: AdminClient, itemId: string, memberId: string): Promise<TickResult> {
  const groups = (await loadTeeSheets(admin)).flatMap(v => v.groups)
  const group = groups.find(g => g.items.some(i => i.id === itemId))
  const found: SheetItem | undefined = group?.items.find(i => i.id === itemId)
  if (!group || !found) return 'stale'

  switch (found.action) {
    case 'add':
    case 'tell_host': {
      const { error } = await admin.from('tee_sheet_entries').insert({
        event_id: group.event_id,
        person_key: found.key,
        name: found.name,
        event_date: group.date,
        tee_time: group.time,
        entered_by: memberId,
      })
      // 23505: ticked twice. It's on the sheet, which is what was said.
      if (error && error.code !== '23505') throw new Error(error.message)
      return 'done'
    }
    case 'remove':
    case 'tell_no_host':
      await takeOff(admin, group.event_id, found.key, memberId)
      return 'done'
    case 'move': {
      const { error } = await admin
        .from('tee_sheet_entries')
        .update({ event_date: group.date, tee_time: group.time })
        .eq('event_id', group.event_id)
        .in('person_key', group.entered.map(p => p.key))
        .is('removed_at', null)
      if (error) throw new Error(error.message)
      return 'done'
    }
  }
}

/** Marks an entry as not on the club's sheet: taken off, or ticked by mistake. */
export async function takeOff(admin: AdminClient, eventId: string, key: string, memberId: string): Promise<void> {
  const { error } = await admin
    .from('tee_sheet_entries')
    .update({ removed_at: new Date().toISOString(), removed_by: memberId })
    .eq('event_id', eventId)
    .eq('person_key', key)
    .is('removed_at', null)
  if (error) throw new Error(error.message)
}
