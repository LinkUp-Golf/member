export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store' // else Supabase reads are cached for a year (CLAUDE.md, gotcha 7)

// ============================================================
// POST /api/webhooks/ghl/bookings
//
// Receives GHL workflow HTTP actions that signal booking status
// changes. Updates all Supabase booking rows in the group.
//
// AUTH
//   Header: x-linkup-secret: <GHL_BOOKING_WEBHOOK_SECRET>
//   Set this as a custom header in every GHL workflow HTTP action.
//
// SUPPORTED EVENTS
//   event: "availability_confirmed"  — opportunity moved to Availability Confirmed stage
//   event: "payment_confirmed"       — opportunity moved to Payment Confirmed stage
//   event: "cancelled"               — opportunity cancelled (soft cancel)
//   event: "deleted"                 — appointment deleted in GHL; removes the Supabase row
//
// REQUIRED PAYLOAD (JSON body)
//   {
//     "event": "availability_confirmed" | "payment_confirmed" | "cancelled" | "deleted",
//     "ghlBookingId": "{{appointment.id}}"
//   }
//
// GHL WORKFLOW SETUP (hand this to the workflow developer)
// ─────────────────────────────────────────────────────────
//   1. Trigger: "Opportunity Stage Changed" (or "Appointment Cancelled" /
//      "Appointment Deleted" for the "cancelled" / "deleted" events)
//   2. Action: HTTP Request
//        Method : POST
//        URL    : https://app.linkup.golf/api/webhooks/ghl/bookings
//        Headers: Content-Type: application/json
//                 x-linkup-secret: <GHL_BOOKING_WEBHOOK_SECRET value from .env>
//        Body   : {
//                   "event": "availability_confirmed",   ← hardcode per workflow
//                   "ghlBookingId": "{{appointment.id}}"
//                 }
//   3. Create one workflow per event type, each hardcoding its own "event" value.
//      The merge field {{appointment.id}} resolves to the GHL calendar event ID.
//
// NOTE: ghlBookingId is the GHL calendar appointment/event ID (not opportunity ID).
//       It is available as {{appointment.id}} in GHL workflow merge fields.
// ============================================================

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { cancelBooking } from '@/lib/ghl/client'
import { logger } from '@/lib/logger'
import { NotificationTemplates } from '@/lib/push'
import { notifyMember } from '@/lib/notify'
import { isPayAtClub } from '@/lib/bookings/payment-options'
import { format } from 'date-fns'

type BookingEvent = 'availability_confirmed' | 'payment_confirmed' | 'cancelled' | 'deleted'

const VALID_EVENTS = new Set<BookingEvent>([
  'availability_confirmed',
  'payment_confirmed',
  'cancelled',
  'deleted',
])

export async function POST(request: NextRequest) {
  // ── Auth ──────────────────────────────────────────────────
  const secret = request.headers.get('x-linkup-secret')
  if (!secret || secret !== (process.env.GHL_BOOKING_WEBHOOK_SECRET ?? '')) {
    logger.warn('GHL booking webhook: invalid secret')
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  // ── Parse ──────────────────────────────────────────────────
  let body: { event?: string; ghlBookingId?: string }
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const { event, ghlBookingId } = body

  if (!event || !ghlBookingId) {
    return NextResponse.json({ error: 'event and ghlBookingId are required' }, { status: 400 })
  }

  if (!VALID_EVENTS.has(event as BookingEvent)) {
    return NextResponse.json({ error: `Unknown event: ${event}` }, { status: 400 })
  }

  logger.info('GHL booking webhook received', {
    action: 'ghl_booking_webhook',
    metadata: { event, ghlBookingId },
  })

  const supabase = createAdminClient()

  // ── Find primary booking by GHL appointment ID ─────────────
  const { data: primary, error: findError } = await supabase
    .from('bookings')
    .select('id, member_id, ghl_booking_id, status, payment_method, playing_host')
    .eq('ghl_booking_id', ghlBookingId)
    .maybeSingle()

  if (findError) {
    logger.error('GHL booking webhook: DB lookup failed', { action: 'ghl_booking_webhook', errorMessage: findError.message })
    return NextResponse.json({ error: findError.message }, { status: 500 })
  }

  if (!primary) {
    // Unknown appointment — acknowledge so GHL doesn't retry indefinitely
    logger.warn('GHL booking webhook: no booking found', { action: 'ghl_booking_webhook', metadata: { ghlBookingId } })
    return NextResponse.json({ received: true, matched: false })
  }

  // ── Appointment deleted in GHL — remove the Supabase row ────
  // GHL is the source of truth: the appointment is already gone on their side
  // (that deletion is what fired this webhook), so we only delete our row. We
  // deliberately do NOT call back to GHL — it would 404.
  if (event === 'deleted') {
    const { error: deleteError } = await supabase
      .from('bookings')
      .delete()
      .eq('id', primary.id)

    if (deleteError) {
      logger.error('GHL booking webhook: delete failed', { action: 'ghl_booking_webhook', errorMessage: deleteError.message })
      return NextResponse.json({ error: deleteError.message }, { status: 500 })
    }

    logger.info('GHL booking webhook: deleted', {
      action: 'ghl_booking_webhook',
      metadata: { bookingId: primary.id, ghlBookingId },
    })

    return NextResponse.json({ received: true, matched: true, deleted: 1 })
  }

  if (primary.status === event) {
    // Idempotent — already in this state
    return NextResponse.json({ received: true, matched: true, updated: 0 })
  }

  // ── A round settled at the club is never "payment due" ──────
  // 'availability_confirmed' is our "payment due" state, and it carries a push
  // telling the member to go and pay. Neither applies to a round being settled
  // with the club: there is no checkout to send them to, and at a club-only
  // venue the row was created confirmed for exactly that reason (see
  // PAY_AT_CLUB_BOOKING_STATUS). A GHL workflow announcing this stage anyway —
  // they fire on their own pipeline, which doesn't know how the round is being
  // paid — would move the round backwards and chase the member for money we
  // aren't owed. Acknowledged and dropped.
  // Nor is the playing host's seat, which is free (see @/lib/bookings/playing-host).
  if (event === 'availability_confirmed' && (isPayAtClub(primary) || primary.playing_host)) {
    logger.info('GHL booking webhook: ignored payment-due stage on a pay-at-club round', {
      action: 'ghl_booking_webhook',
      metadata: { bookingId: primary.id, status: primary.status },
    })
    return NextResponse.json({ received: true, matched: true, updated: 0 })
  }

  // ── Update the individual booking row ───────────────────────
  const { error: updateError } = await supabase
    .from('bookings')
    .update({ status: event })
    .eq('id', primary.id)

  if (updateError) {
    logger.error('GHL booking webhook: update failed', { action: 'ghl_booking_webhook', errorMessage: updateError.message })
    return NextResponse.json({ error: updateError.message }, { status: 500 })
  }

  logger.info('GHL booking webhook: updated', {
    action: 'ghl_booking_webhook',
    metadata: { event, bookingId: primary.id },
  })

  // Notify member when availability is confirmed — payment is now due
  if (event === 'availability_confirmed') {
    const { data: bookingRow } = await supabase
      .from('bookings')
      .select('booking_date, tee_time')
      .eq('id', primary.id)
      .single()
    if (bookingRow) {
      const displayDate = format(new Date(`${bookingRow.booking_date}T12:00:00`), 'EEEE, MMMM d')
      const displayTime = (bookingRow.tee_time as string).slice(0, 5)
      notifyMember(
        primary.member_id,
        NotificationTemplates.bookingPaymentReady(displayDate, displayTime)
      ).catch(() => {})
    }
  }

  // Mark GHL appointment as cancelled when the event is cancelled
  if (event === 'cancelled' && primary.ghl_booking_id) {
    const { data: bookingMember } = await supabase
      .from('members')
      .select('ghl_contact_id')
      .eq('id', primary.member_id)
      .single()
    await cancelBooking(primary.ghl_booking_id, bookingMember?.ghl_contact_id ?? undefined).catch(() => {})
  }

  return NextResponse.json({ received: true, matched: true, updated: 1 })
}
