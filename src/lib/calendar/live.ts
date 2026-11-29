// Whether the community calendar has replaced Book for members — an admin's
// switch on Admin → Calendar (app_settings.community_calendar_live,
// 20261128000008). Server-only.
//
// Off until Greg has imported Aviara's bookings on production. On:
//   * the member menu's Book tab opens /calendar (AppNav, via CalendarLiveProvider)
//   * Book's tee-time screens send members to /calendar; My bookings stays,
//     so rounds booked before the switch are still there to see and cancel
//   * POST /api/bookings/create refuses new bookings (admins still add players
//     from Admin → Bookings)
//
// Cached for 30 seconds per server instance. A read that fails counts as off:
// the old Book keeps working rather than members finding nowhere to book.

import { unstable_noStore as noStore } from 'next/cache'
import { createAdminClient } from '@/lib/supabase-server'
import { logger } from '@/lib/logger'

export const CALENDAR_LIVE_KEY = 'community_calendar_live'
const TTL_MS = 30_000

let cache: { value: boolean; at: number } | null = null

export async function calendarLive(): Promise<boolean> {
  // Never from Next's data cache. In Next 14.2 `dynamic = 'force-dynamic'`
  // on the (app) layout doesn't stop its fetches being cached, and Supabase
  // reads are fetches: the layout kept reading the switch as it was at its
  // first render (off) and members stayed on the old Book page after Greg
  // made the calendar live (2026-11-29), while Admin → Calendar, a route
  // handler, read it fresh and said live.
  noStore()
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value
  try {
    const { data, error } = await createAdminClient()
      .from('app_settings')
      .select('value')
      .eq('key', CALENDAR_LIVE_KEY)
      .maybeSingle()
    if (error) throw new Error(error.message)
    const value = data?.value === true
    cache = { value, at: Date.now() }
    return value
  } catch (err) {
    logger.warn('calendar live switch unreadable; treating as off', {
      action: 'calendar.live',
      errorMessage: err instanceof Error ? err.message : String(err),
    })
    return false
  }
}

export async function setCalendarLive(value: boolean, memberId: string): Promise<void> {
  const { error } = await createAdminClient()
    .from('app_settings')
    .upsert({ key: CALENDAR_LIVE_KEY, value, updated_at: new Date().toISOString(), updated_by: memberId })
  if (error) throw new Error(error.message)
  cache = { value, at: Date.now() }
}
