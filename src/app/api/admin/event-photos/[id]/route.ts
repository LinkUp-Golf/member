export const dynamic = 'force-dynamic'

// POST /api/admin/event-photos/[id]
//   { action: 'approve', image_url, amount?, note? } — pays the host's credit
//     (award_event_host_credit, which also refuses a photo replaced since the
//     admin looked) and copies the photo to GHL's media library.
//   { action: 'decline', image_url, reason } — the host is told why and may send another.

import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { sanitiseText, validateUUID } from '@/lib/validation'
import { HOST_EVENT_GUEST_RATE_USD } from '@/lib/constants'
import { mirrorProofToGhl } from '@/lib/hosts/proofs'
import { NotificationTemplates } from '@/lib/push'
import { notifyMember } from '@/lib/notify'
import { logger } from '@/lib/logger'
import type { AuthContext } from '@/lib/auth/types'

const MAX_AWARD = 10_000
const CHANGED = 'The host replaced this photo. Reload to see the new one.'
const ANSWERED = 'This photo has already been answered or taken back.'

export const POST = withAdminAuth(async (req: NextRequest, ctx: AuthContext) => {
  const id = req.nextUrl.pathname.split('/').filter(Boolean).pop() ?? ''
  if (!validateUUID(id, 'id').valid) return NextResponse.json({ error: 'Unknown photo' }, { status: 404 })
  const body = (await req.json().catch(() => ({}))) as { action?: unknown; image_url?: unknown; amount?: unknown; note?: unknown; reason?: unknown }
  const imageUrl = typeof body.image_url === 'string' ? body.image_url : ''

  const admin = createAdminClient()
  const { data: proof } = await admin
    .from('event_host_proofs')
    .select('id, host_member_id, event_id, event_date, image_url, status, course:courses(name)')
    .eq('id', id)
    .maybeSingle()
  if (!proof) return NextResponse.json({ error: ANSWERED }, { status: 409 })
  const host = proof.host_member_id as string

  const audit = async (action: string, payload: Record<string, unknown>) => {
    try {
      await admin.from('admin_audit_log').insert({ admin_id: ctx.userId, action, target_type: 'event_host_proof', target_id: id, payload: { event_id: proof.event_id, ...payload } })
    } catch { /* the record of it is the row itself */ }
  }

  if (body.action === 'decline') {
    const reason = typeof body.reason === 'string' ? body.reason.trim().slice(0, 500) : ''
    if (!reason) return NextResponse.json({ error: 'Say why, so the host knows what to send.' }, { status: 400 })
    const { data, error } = await admin
      .from('event_host_proofs')
      .update({ status: 'declined', decline_reason: reason, reviewed_by: ctx.memberId, reviewed_at: new Date().toISOString() })
      .eq('id', id)
      .eq('status', 'pending')
      .eq('image_url', imageUrl)
      .select('id')
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!data?.length) return NextResponse.json({ error: proof.status === 'pending' ? CHANGED : ANSWERED }, { status: 409 })
    await audit('events.host_credit.declined', { reason })
    void notifyMember(host, NotificationTemplates.eventPhotoDeclined(reason, proof.event_id as string)).catch(() => {})
    return NextResponse.json({ declined: true })
  }

  if (body.action !== 'approve') return NextResponse.json({ error: 'Pay or turn down?' }, { status: 400 })
  const amount = body.amount === undefined || body.amount === '' ? HOST_EVENT_GUEST_RATE_USD : Number(body.amount)
  if (!Number.isFinite(amount) || amount <= 0 || amount > MAX_AWARD) return NextResponse.json({ error: 'Enter a credit amount greater than zero.' }, { status: 400 })
  const note = typeof body.note === 'string' && body.note.trim() ? sanitiseText(body.note.trim().slice(0, 300)) : null

  const { error } = await admin.rpc('award_event_host_credit', {
    p_proof_id: id,
    p_image_url: imageUrl,
    p_amount: amount,
    p_note: note,
    p_created_by: ctx.memberId,
  })
  if (error) {
    if (error.message.startsWith('PHOTO_CHANGED')) return NextResponse.json({ error: CHANGED }, { status: 409 })
    if (/^PROOF_NOT/.test(error.message)) return NextResponse.json({ error: ANSWERED }, { status: 409 })
    logger.error('event host credit failed', { action: 'admin.event_photos', metadata: { proof_id: id }, errorMessage: error.message })
    return NextResponse.json({ error: 'Could not pay the credit.' }, { status: 500 })
  }

  await audit('events.host_credit.awarded', { amount, note })
  void notifyMember(host, NotificationTemplates.hostCreditApproved(amount)).catch(() => {})
  const course = (Array.isArray(proof.course) ? proof.course[0] : proof.course) as { name: string } | null
  // The credit is paid either way. Awaited: the function may be frozen once it answers.
  await mirrorProofToGhl({
    admin,
    proof: { id, image_url: imageUrl },
    courseName: course?.name ?? null,
    eventDate: proof.event_date as string,
    actorId: ctx.userId,
    table: 'event_host_proofs',
  })
  return NextResponse.json({ paid: amount })
})
