export const dynamic = 'force-dynamic'

// GET /api/admin/event-photos — hosts' photos of calendar events: every one
// waiting, oldest first, and the last 20 answered.

import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { memberNames } from '@/lib/events/manage'
import { HOST_EVENT_GUEST_RATE_USD } from '@/lib/constants'

const COLUMNS =
  'id, event_id, host_member_id, event_date, image_url, status, decline_reason, created_at, reviewed_at, ' +
  'course:courses(name), event:events(tee_time, actual_tee_time), ledger:credit_ledger(amount)'

interface Row {
  id: string
  event_id: string
  host_member_id: string
  event_date: string
  image_url: string
  status: string
  decline_reason: string | null
  course: { name: string } | null
  event: { tee_time: string; actual_tee_time: string | null } | null
  ledger: { amount: number } | null
}

export const GET = withAdminAuth(async () => {
  const admin = createAdminClient()
  const [waiting, answered] = await Promise.all([
    admin.from('event_host_proofs').select(COLUMNS).eq('status', 'pending').order('created_at'),
    admin.from('event_host_proofs').select(COLUMNS).neq('status', 'pending').order('reviewed_at', { ascending: false }).limit(20),
  ])
  const error = waiting.error ?? answered.error
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const rows = [...(waiting.data ?? []), ...(answered.data ?? [])] as unknown as Row[]
  const eventIds = rows.filter(r => r.status === 'pending').map(r => r.event_id)
  const { data: regs, error: regsError } = eventIds.length
    ? await admin.from('event_registrations').select('event_id, member_id, guest_names').in('event_id', eventIds).eq('status', 'joined').eq('awaiting_confirmation', false)
    : { data: [], error: null }
  if (regsError) return NextResponse.json({ error: regsError.message }, { status: 500 })
  const names = await memberNames(admin, [...new Set([...rows.map(r => r.host_member_id), ...(regs ?? []).map(r => r.member_id as string)])])

  return NextResponse.json({
    amount: HOST_EVENT_GUEST_RATE_USD,
    photos: rows.map(r => ({
      id: r.id,
      host_name: names.get(r.host_member_id) ?? 'Host',
      venue_name: r.course?.name ?? '',
      event_date: r.event_date,
      tee_time: r.event?.actual_tee_time ?? r.event?.tee_time ?? null,
      image_url: r.image_url,
      status: r.status,
      decline_reason: r.decline_reason,
      paid: r.ledger ? Number(r.ledger.amount) : null,
      players: (regs ?? [])
        .filter(g => g.event_id === r.event_id && g.member_id !== r.host_member_id)
        .flatMap(g => [names.get(g.member_id as string) ?? 'Member', ...((g.guest_names as string[] | null) ?? []).map(n => `${n} (guest)`)]),
    })),
  })
})
