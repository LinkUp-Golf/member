export const dynamic = 'force-dynamic'

// POST   /api/host/event-photos/[event id]  (multipart, `file`) — the host's
//   photo of an event they hosted. Sending again replaces it until an admin
//   has paid the credit; after one is turned down it goes back to be looked at.
// DELETE /api/host/event-photos/[event id] — takes a photo still waiting back.
//
// Admins are told of a new photo. Rules: src/lib/events/host-credit.ts; one
// credit per host, venue and day is also held by the database.

import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { withHostAuth, type HostAuthContext } from '@/lib/auth/with-host-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { validateUUID } from '@/lib/validation'
import { canSendPhoto, PHOTO_REFUSALS } from '@/lib/events/host-credit'
import { loadPhotoRows } from '@/lib/events/host-photos'
import { noticeDate } from '@/lib/events/notices'
import type { EventRow } from '@/lib/events/rules'
import { PROOF_BUCKET, proofStoragePath } from '@/lib/hosts/proofs'
import { NotificationTemplates } from '@/lib/push'
import { notifyAdmins } from '@/lib/notify'
import { logger } from '@/lib/logger'

const EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' }
const MAX_BYTES = 10 * 1024 * 1024

type Admin = ReturnType<typeof createAdminClient>

async function loadOwn(admin: Admin, ctx: HostAuthContext, id: string | undefined) {
  if (!id || !validateUUID(id, 'id').valid) return null
  const { data: event } = await admin.from('events').select('*').eq('id', id).eq('host_member_id', ctx.memberId).maybeSingle()
  if (!event) return null
  return (await loadPhotoRows(admin, [event as EventRow], new Date()))[0] ?? null
}

async function removeImage(admin: Admin, url: string) {
  const path = proofStoragePath(url)
  if (!path) return
  const { error } = await admin.storage.from(PROOF_BUCKET).remove([path])
  if (error) logger.warn('event photo left in storage', { action: 'host.event_photo', metadata: { path }, errorMessage: error.message })
}

export const POST = withHostAuth(async (req: NextRequest, ctx: HostAuthContext, routeCtx?: { params: Record<string, string> }) => {
  const form = await req.formData().catch(() => null)
  const file = form?.get('file')
  if (!(file instanceof File)) return NextResponse.json({ error: 'Choose a photo.' }, { status: 400 })
  const ext = EXT[file.type]
  if (!ext) return NextResponse.json({ error: 'Use a JPG, PNG, or WebP image.' }, { status: 400 })
  if (file.size > MAX_BYTES) return NextResponse.json({ error: 'Image must be under 10 MB.' }, { status: 400 })

  const admin = createAdminClient()
  const row = await loadOwn(admin, ctx, routeCtx?.params?.['id'])
  if (!row) return NextResponse.json({ error: 'That event isn’t yours.' }, { status: 404 })
  if (!canSendPhoto(row.state)) return NextResponse.json({ error: PHOTO_REFUSALS[row.state] ?? 'This event can’t earn credit.' }, { status: 409 })

  const path = `host-proofs/events/${row.event.id}/${Date.now()}.${ext}`
  const { error: uploadError } = await admin.storage.from(PROOF_BUCKET).upload(path, await file.arrayBuffer(), { contentType: file.type, upsert: false })
  if (uploadError) return NextResponse.json({ error: 'Upload failed. Try again.' }, { status: 500 })
  const { data: { publicUrl } } = admin.storage.from(PROOF_BUCKET).getPublicUrl(path)

  // Whoever hosts it now: an admin may have changed the host since a photo was turned down.
  const values = {
    image_url: publicUrl,
    status: 'pending',
    decline_reason: null,
    reviewed_by: null,
    reviewed_at: null,
    host_member_id: ctx.memberId,
    course_id: row.event.course_id,
    event_date: row.event.event_date,
  }
  // Guarded on status: an admin paying it meanwhile wins, and this changes nothing.
  const { data: saved, error } = row.proof
    ? await admin.from('event_host_proofs').update(values).eq('id', row.proof.id).in('status', ['pending', 'declined']).select('id')
    : await admin.from('event_host_proofs').insert({ ...values, event_id: row.event.id }).select('id')
  if (error || !saved?.length) {
    await removeImage(admin, publicUrl)
    if (error && error.code !== '23505') return NextResponse.json({ error: 'Could not save the photo. Try again.' }, { status: 500 })
    return NextResponse.json({ error: error ? PHOTO_REFUSALS.same_day : PHOTO_REFUSALS.approved }, { status: 409 })
  }
  if (row.proof) await removeImage(admin, row.proof.image_url)

  // A replacement of one still waiting is already on the admins' list.
  if (row.state !== 'pending') {
    void notifyAdmins(NotificationTemplates.eventPhotoSubmittedForAdmins(ctx.host.name, row.venueName, noticeDate(row.event.event_date), row.event.id)).catch(() => {})
  }
  return NextResponse.json({ sent: true, replaced: !!row.proof }, { status: 201 })
})

export const DELETE = withHostAuth(async (_req: NextRequest, ctx: HostAuthContext, routeCtx?: { params: Record<string, string> }) => {
  const admin = createAdminClient()
  const row = await loadOwn(admin, ctx, routeCtx?.params?.['id'])
  if (!row?.proof) return NextResponse.json({ error: 'There’s no photo to remove.' }, { status: 404 })
  const { data, error } = await admin
    .from('event_host_proofs')
    .delete()
    .eq('id', row.proof.id)
    .eq('host_member_id', ctx.memberId)
    .eq('status', 'pending')
    .select('id, image_url')
  if (error) return NextResponse.json({ error: 'Could not remove the photo.' }, { status: 500 })
  const gone = data?.[0]
  if (!gone) return NextResponse.json({ error: 'That photo has already been looked at.' }, { status: 409 })
  await removeImage(admin, gone.image_url as string)
  return NextResponse.json({ removed: true })
})
