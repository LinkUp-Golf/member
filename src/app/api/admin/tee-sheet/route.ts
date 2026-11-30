export const dynamic = 'force-dynamic'

// The Captain venue's tee sheet to-do list (src/lib/tee-sheet). Admins only.
//
// GET    /api/admin/tee-sheet            → { venues: [{ name, groups }], open }
// GET    /api/admin/tee-sheet?count=1    → { open }
// POST   /api/admin/tee-sheet { item_id } — made at the club. 409 when that
//        change is no longer on the list (reload).
// DELETE /api/admin/tee-sheet?event_id=&key= — not on the club's sheet after
//        all; it goes back on the list.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { loadTeeSheets, takeOff, tickItem } from '@/lib/tee-sheet/load'
import { openCount } from '@/lib/tee-sheet/todo'
import { validateUUID } from '@/lib/validation'
import { logger } from '@/lib/logger'
import type { AuthContext } from '@/lib/auth/types'

function failed(action: string, err: unknown) {
  logger.error('tee sheet: failed', {
    action: `tee_sheet.${action}`,
    errorMessage: err instanceof Error ? err.message : String(err),
  })
  return NextResponse.json({ error: 'The tee sheet list could not be read or saved. Nothing has been ticked off.' }, { status: 500 })
}

export const GET = withAdminAuth(async (req: NextRequest, _ctx: AuthContext) => {
  try {
    const venues = await loadTeeSheets(createAdminClient())
    const open = openCount(venues.flatMap(v => v.groups))
    return NextResponse.json(req.nextUrl.searchParams.get('count') ? { open } : { venues, open })
  } catch (err) {
    return failed('load', err)
  }
})

export const POST = withAdminAuth(async (req: NextRequest, ctx: AuthContext) => {
  const body = (await req.json().catch(() => ({}))) as { item_id?: unknown }
  if (typeof body.item_id !== 'string' || !body.item_id) {
    return NextResponse.json({ error: 'Which change?' }, { status: 400 })
  }
  try {
    const result = await tickItem(createAdminClient(), body.item_id, ctx.memberId)
    if (result === 'stale') {
      return NextResponse.json({ error: 'That changed while you were entering it. Here is the latest list.', code: 'stale' }, { status: 409 })
    }
    return NextResponse.json({ done: true })
  } catch (err) {
    return failed('tick', err)
  }
})

export const DELETE = withAdminAuth(async (req: NextRequest, ctx: AuthContext) => {
  const eventId = req.nextUrl.searchParams.get('event_id') ?? ''
  const key = req.nextUrl.searchParams.get('key') ?? ''
  if (!validateUUID(eventId, 'event_id').valid || !key) return NextResponse.json({ error: 'Which entry?' }, { status: 400 })
  try {
    await takeOff(createAdminClient(), eventId, key, ctx.memberId)
    return NextResponse.json({ undone: true })
  } catch (err) {
    return failed('undo', err)
  }
})
