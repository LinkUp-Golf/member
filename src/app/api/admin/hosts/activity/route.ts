export const dynamic = 'force-dynamic'

// GET /api/admin/hosts/activity?from=YYYY-MM&to=YYYY-MM
//   → { from, to, hosts: [{ member_id, name }], events: ActivityEvent[] }
//
// The community calendar's events each host posted, played in the months from
// `from` to `to` (default: three months back to two ahead), and every active
// host, so one who posted nothing still shows. For Admin → Hosts → Activity;
// the counting is src/lib/hosts/activity.ts. Admins only.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { memberNames } from '@/lib/events/manage'
import { addMonths, monthsBetween, type ActivityEvent } from '@/lib/hosts/activity'

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/
const PAGE = 1000

export const GET = withAdminAuth(async (req: NextRequest) => {
  const current = todayAtVenue(AVIARA_TIMEZONE).slice(0, 7)
  const fromParam = req.nextUrl.searchParams.get('from') ?? ''
  const toParam = req.nextUrl.searchParams.get('to') ?? ''
  const from = MONTH_RE.test(fromParam) ? fromParam : addMonths(current, -3)
  const to = MONTH_RE.test(toParam) ? toParam : addMonths(current, 2)
  const months = monthsBetween(from, to)
  if (months.length === 0 || months.length > 24) {
    return NextResponse.json({ error: 'Pick up to 24 months, earliest first.' }, { status: 400 })
  }
  const lastDay = `${addMonths(to, 1)}-01`

  const admin = createAdminClient()
  const events: (ActivityEvent & { course_id: string })[] = []
  for (let offset = 0; ; offset += PAGE) {
    const { data, error } = await admin
      .from('events')
      .select('id, host_member_id, event_date, created_at, status, tee_time, actual_tee_time, foursomes, course_id')
      .not('host_member_id', 'is', null)
      .gte('event_date', `${from}-01`)
      .lt('event_date', lastDay)
      .order('event_date')
      .range(offset, offset + PAGE - 1)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    for (const e of data ?? []) {
      events.push({
        id: e.id as string,
        host_member_id: e.host_member_id as string,
        event_date: e.event_date as string,
        created_at: e.created_at as string,
        status: e.status as string,
        tee_time: ((e.actual_tee_time ?? e.tee_time) as string ?? '').slice(0, 5),
        foursomes: (e.foursomes as number) ?? 1,
        venue_name: '',
        course_id: e.course_id as string,
      })
    }
    if ((data ?? []).length < PAGE) break
  }

  const [{ data: courses }, { data: hosts, error: hostsError }] = await Promise.all([
    admin.from('courses').select('id, name').in('id', [...new Set(events.map(e => e.course_id))]),
    admin.from('hosts').select('member_id, name').eq('status', 'active'),
  ])
  if (hostsError) return NextResponse.json({ error: hostsError.message }, { status: 500 })
  const venue = new Map((courses ?? []).map(c => [c.id as string, c.name as string]))

  // Members' own names: hosts.name can be a business, and the events name the member.
  const ids = [...new Set([...events.map(e => e.host_member_id), ...(hosts ?? []).map(h => h.member_id as string)])]
  const names = new Map<string, string>()
  for (let i = 0; i < ids.length; i += 100) (await memberNames(admin, ids.slice(i, i + 100))).forEach((v, k) => names.set(k, v))

  return NextResponse.json({
    from,
    to,
    current,
    hosts: (hosts ?? []).map(h => ({ member_id: h.member_id as string, name: names.get(h.member_id as string) ?? (h.name as string) })),
    names: Object.fromEntries(names),
    events: events.map(({ course_id, ...e }) => ({ ...e, venue_name: venue.get(course_id) ?? '' })),
  })
})
