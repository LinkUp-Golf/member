export const dynamic = 'force-dynamic'
export const maxDuration = 120

// GET  /api/admin/matching/[memberId]/pair/[otherId] — both members' own words
//   side by side (their written answers, or their profile summaries if they
//   haven't written any), and the AI's kept view of the pair, if any.
// POST — Ask AI: asks Claude about this pair now (about 5 cents) and keeps the
//   answer until either member changes their words (Greg, 2026-12-03:
//   "AI should only judge when asked").
//
// Admins only. Members never see either. What reaches Claude, and what
// doesn't (names, gender, age...), is in src/lib/matching/reading/pair.ts.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { logger } from '@/lib/logger'
import { validateUUID } from '@/lib/validation'
import { READING_MODEL, askPairView, readingEnabled } from '@/lib/matching/reading/ask'
import { loadPairSide, loadPairView, savePairView, type PairSide } from '@/lib/matching/reading/pair-store'
import type { AuthContext } from '@/lib/auth/types'

type RouteCtx = { params: Record<string, string> }

const log = logger.child({ action: 'admin.matching.pair' })

async function load(routeCtx?: RouteCtx): Promise<{ admin: ReturnType<typeof createAdminClient>; x: PairSide; y: PairSide } | NextResponse> {
  const ids = [routeCtx?.params?.['memberId'], routeCtx?.params?.['otherId']]
  if (ids.some(id => !id || !validateUUID(id, 'id').valid) || ids[0] === ids[1]) {
    return NextResponse.json({ error: 'Member not found' }, { status: 404 })
  }
  const admin = createAdminClient()
  const [x, y] = await Promise.all([loadPairSide(admin, ids[0] as string), loadPairSide(admin, ids[1] as string)])
  if (!x || !y) return NextResponse.json({ error: 'Member not found' }, { status: 404 })
  return { admin, x, y }
}

const publicSide = (s: PairSide) => ({ id: s.id, firstName: s.firstName, source: s.source, answers: s.answers })

export const GET = withAuth(
  async (_req: NextRequest, _ctx: AuthContext, routeCtx?: RouteCtx) => {
    try {
      const loaded = await load(routeCtx)
      if (loaded instanceof NextResponse) return loaded
      const { admin, x, y } = loaded
      // The words matter more than the kept view: show them even if it can't be read.
      const kept = await loadPairView(admin, x, y).catch(err => {
        log.warn('Kept view unreadable', { errorMessage: err instanceof Error ? err.message : String(err) })
        return null
      })
      return NextResponse.json({ sides: [publicSide(x), publicSide(y)], kept, aiEnabled: readingEnabled() })
    } catch (err) {
      log.error('Pair load failed', { errorMessage: err instanceof Error ? err.message : String(err) })
      return NextResponse.json({ error: 'Could not load these two members.' }, { status: 500 })
    }
  },
  { requireAdmin: true, skipGHLCheck: true },
)

export const POST = withAuth(
  async (_req: NextRequest, ctx: AuthContext, routeCtx?: RouteCtx) => {
    if (!readingEnabled()) return NextResponse.json({ error: 'Ask AI is off: no Anthropic key is set.' }, { status: 503 })
    try {
      const loaded = await load(routeCtx)
      if (loaded instanceof NextResponse) return loaded
      const { admin, x, y } = loaded
      const blank = [x, y].find(s => !Object.values(s.answers).some(v => v.trim()))
      if (blank) {
        return NextResponse.json({ error: `${blank.firstName} has no answers or profile summaries for the AI to read.` }, { status: 409 })
      }
      const result = await askPairView(x, y)
      if (!result.ok) {
        log.warn('Ask AI failed', { metadata: { reason: result.reason } })
        return NextResponse.json({ error: "The AI couldn't answer just now. Please try again." }, { status: 502 })
      }
      const askedAt = await savePairView(admin, x, y, result.value, READING_MODEL, ctx.userId)
      log.info('Asked AI about a pair', { metadata: { tokens: result.tokens, verdict: result.value.verdict } })
      return NextResponse.json({ kept: { view: result.value, askedAt, current: true } })
    } catch (err) {
      log.error('Ask AI crashed', { errorMessage: err instanceof Error ? err.message : String(err) })
      return NextResponse.json({ error: 'Could not ask the AI. Please try again.' }, { status: 500 })
    }
  },
  { requireAdmin: true, skipGHLCheck: true },
)
