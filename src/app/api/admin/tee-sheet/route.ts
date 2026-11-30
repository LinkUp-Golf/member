export const dynamic = 'force-dynamic'

// Admin → Tee Sheet (src/lib/tee-sheet/sync.ts). Admins only.
//
// GET    → { venue, connected, syncs } — newest first, the last 20
// GET    ?count=1 → { open } — what needs somebody, for the menu badge
// POST   → { code } — connects the extension; the code before stops working
// DELETE → disconnects it

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { loadSheetVenue } from '@/lib/tee-sheet/load'
import { connectExtension, disconnectExtension, extensionConnected, latestSyncs } from '@/lib/tee-sheet/sync'
import { logger } from '@/lib/logger'
import type { AuthContext } from '@/lib/auth/types'

const HISTORY = 20

function failed(action: string, err: unknown) {
  logger.error('tee sheet: failed', {
    action: `tee_sheet.${action}`,
    errorMessage: err instanceof Error ? err.message : String(err),
  })
  return NextResponse.json({ error: 'The tee sheet sync could not be read or saved.' }, { status: 500 })
}

export const GET = withAdminAuth(async (req: NextRequest, _ctx: AuthContext) => {
  try {
    const admin = createAdminClient()
    const venue = await loadSheetVenue(admin)
    if (req.nextUrl.searchParams.get('count')) {
      const [last] = venue ? await latestSyncs(admin, venue.id, 1) : []
      const open = !last ? 0 : last.status === 'failed' ? 1 : last.pending.length + last.problems.filter(p => p.kind === 'attention').length
      return NextResponse.json({ open })
    }
    const [connected, syncs] = await Promise.all([
      extensionConnected(admin),
      venue ? latestSyncs(admin, venue.id, HISTORY) : Promise.resolve([]),
    ])
    return NextResponse.json({ venue: venue?.name ?? null, connected, syncs })
  } catch (err) {
    return failed('load', err)
  }
})

export const POST = withAdminAuth(async (_req: NextRequest, ctx: AuthContext) => {
  try {
    return NextResponse.json({ code: await connectExtension(createAdminClient(), ctx.memberId) })
  } catch (err) {
    return failed('connect', err)
  }
})

export const DELETE = withAdminAuth(async (_req: NextRequest, _ctx: AuthContext) => {
  try {
    await disconnectExtension(createAdminClient())
    return NextResponse.json({ connected: false })
  } catch (err) {
    return failed('disconnect', err)
  }
})
