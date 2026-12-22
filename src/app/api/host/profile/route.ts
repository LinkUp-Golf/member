export const dynamic = 'force-dynamic'

// GET /api/host/profile
//   → { profile: HostProfileForm, avatar_url }
//   The caller's own host profile, filled in from what GHL has synced to the
//   app. The club starts as the venue they host at until they name one.
// PUT /api/host/profile   HostProfileForm
//   Saves it, writing to the GHL contact first (all but the message, which is
//   the app's own). 502 and nothing saved when GHL can't take it.
//   The photo is POST /api/profile/avatar; exclusions are /api/host/restrictions.
//
// Hosts only (withHostAuth). Rules: src/lib/hosts/profile.ts.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withHostAuth } from '@/lib/auth/with-host-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { logger } from '@/lib/logger'
import { parseHostProfile } from '@/lib/hosts/profile'
import { loadHostProfile, saveHostProfile } from '@/lib/hosts/profile-store'
import { GhlProfileSyncError } from '@/lib/sync/profile.push'

export const GET = withHostAuth(async (_req: NextRequest, ctx) => {
  try {
    const { form, avatar_url } = await loadHostProfile(createAdminClient(), ctx.memberId)
    return NextResponse.json({ profile: form, avatar_url })
  } catch (err) {
    logger.error('Host profile could not be read', { action: 'host_profile.load', userId: ctx.memberId, errorMessage: String(err) })
    return NextResponse.json({ error: 'Could not load your profile' }, { status: 500 })
  }
})

export const PUT = withHostAuth(async (req: NextRequest, ctx) => {
  const body = await req.json().catch(() => null)
  const admin = createAdminClient()
  try {
    const before = await loadHostProfile(admin, ctx.memberId)
    const parsed = parseHostProfile(body, before.form)
    if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })
    await saveHostProfile(admin, { id: ctx.host.id, memberId: ctx.memberId, ghlContactId: ctx.ghlContactId }, before, parsed.value)
    return NextResponse.json({ profile: parsed.value })
  } catch (err) {
    if (err instanceof GhlProfileSyncError) {
      return NextResponse.json({ error: 'Your changes couldn’t be saved just now. Nothing was changed. Please try again in a minute.' }, { status: 502 })
    }
    logger.error('Host profile could not be saved', { action: 'host_profile.save', userId: ctx.memberId, errorMessage: String(err) })
    return NextResponse.json({ error: 'Could not save your profile. Please try again.' }, { status: 500 })
  }
})
