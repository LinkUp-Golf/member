export const dynamic = 'force-dynamic'

// GET /api/calendar/manage/shuffle-players?date=YYYY-MM-DD[&course_id=]
// The Foursome Shuffle player list (Greg, 2026-12-15): Admin → Calendar's
// "Shuffle sheet players" on a date heading. Everyone on the day, venue by
// venue in tee-time order, with name, title, company, LinkedIn, email and
// phone. Admins only; reads only. Rules: src/lib/events/shuffle-players.ts.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { validateUUID } from '@/lib/validation'
import { shufflePlayers, type ShuffleEvent, type ShuffleRegistration } from '@/lib/events/shuffle-players'

const isDate = (v: unknown): v is string => typeof v === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(v)

export const GET = withAdminAuth(async (req: NextRequest) => {
  const date = req.nextUrl.searchParams.get('date')
  const courseId = req.nextUrl.searchParams.get('course_id')
  if (!isDate(date)) return NextResponse.json({ error: 'Pick a date.' }, { status: 400 })
  if (courseId && !validateUUID(courseId, 'course_id').valid) return NextResponse.json({ error: 'Unknown venue' }, { status: 400 })

  const admin = createAdminClient()
  let query = admin
    .from('events')
    .select('id, course_id, tee_time, actual_tee_time, host_member_id')
    .eq('event_date', date)
    .neq('status', 'cancelled')
  if (courseId) query = query.eq('course_id', courseId)
  const { data: eventRows, error } = await query
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  const events = (eventRows ?? []) as ShuffleEvent[]
  if (events.length === 0) return NextResponse.json({ date, venues: [], players: [] })

  const [{ data: regs, error: regError }, { data: courses }] = await Promise.all([
    admin
      .from('event_registrations')
      .select('event_id, member_id, status, awaiting_confirmation, guest_names, guests_requested, joined_at')
      .in('event_id', events.map(e => e.id))
      .eq('status', 'joined'),
    admin.from('courses').select('id, name').in('id', [...new Set(events.map(e => e.course_id))]),
  ])
  if (regError) return NextResponse.json({ error: regError.message }, { status: 500 })
  const registrations = (regs ?? []) as ShuffleRegistration[]

  const memberIds = [...new Set([
    ...events.map(e => e.host_member_id).filter((id): id is string => !!id),
    ...registrations.map(r => r.member_id),
  ])]
  const [{ data: members, error: membersError }, { data: profiles, error: profilesError }] = memberIds.length
    ? await Promise.all([
        admin.from('members').select('id, first_name, last_name, email, phone').in('id', memberIds),
        // Keyed by the member's id in `id`; member_profiles has no member_id column.
        admin.from('member_profiles').select('id, business_name, role_title, linkedin_url').in('id', memberIds),
      ])
    : [{ data: [], error: null }, { data: [], error: null }]
  if (membersError || profilesError) {
    return NextResponse.json({ error: (membersError ?? profilesError)?.message ?? 'Could not read the players' }, { status: 500 })
  }
  const profileOf = new Map((profiles ?? []).map(p => [p.id as string, p]))

  const players = shufflePlayers(
    events,
    registrations,
    (members ?? []).map(m => {
      const p = profileOf.get(m.id as string)
      return {
        id: m.id as string,
        first_name: m.first_name as string | null,
        last_name: m.last_name as string | null,
        email: m.email as string | null,
        phone: m.phone as string | null,
        title: (p?.role_title as string | null) ?? null,
        company: (p?.business_name as string | null) ?? null,
        linkedin: (p?.linkedin_url as string | null) ?? null,
      }
    }),
  )
  const venues = (courses ?? [])
    .map(c => ({ id: c.id as string, name: c.name as string }))
    .sort((a, b) => a.id.localeCompare(b.id))
  return NextResponse.json({ date, venues, players })
})
