export const dynamic = 'force-dynamic'
// One Claude call, usually 20–40 seconds; the client allows a retry inside.
export const maxDuration = 150

// POST /api/match-survey/reading — has the AI read the member's saved
// answers (only if they changed since the last reading) and returns "Here's
// what we understood". Called by the page straight after saving, and again
// on opening the page if a reading is still pending or failed, so a failure
// mends itself without the member doing anything.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { loadCategories, loadReading, readMember } from '@/lib/matching/reading/store'
import { readingSummary } from '@/lib/matching/reading/summary'
import type { AuthContext } from '@/lib/auth/types'

export const POST = withAuth(async (_req: NextRequest, ctx: AuthContext) => {
  const admin = createAdminClient()
  const outcome = await readMember(admin, ctx.userId)

  if (outcome.status === 'read' || outcome.status === 'unchanged') {
    const row = outcome.status === 'read' ? null : await loadReading(admin, ctx.userId).catch(() => null)
    const reading = outcome.status === 'read' ? outcome.reading : row?.reading
    if (reading) {
      const summary = readingSummary(reading, await loadCategories(admin))
      return NextResponse.json({ status: 'read', summary })
    }
  }
  // Skipped (no key, nothing saved) or failed: the answers are saved either
  // way, and the member is told the summary will follow.
  return NextResponse.json({ status: outcome.status === 'skipped' ? 'pending' : 'failed', summary: null })
})
