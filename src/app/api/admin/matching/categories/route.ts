export const dynamic = 'force-dynamic'

// GET  /api/admin/matching/categories — the Curated Introductions industries
//   and roles, each with where it came from (seed, a member's words, an admin),
//   what it's merged into, and how many members' readings use it (as their
//   own or as who they want to meet).
// POST /api/admin/matching/categories { fromId, intoId } — merge one into
//   another; { fromId, intoId: null } undoes a merge. Readings keep the old id and every reader follows merged_into,
//   so nothing is rewritten (decisions.md, 2026-12-03). Admins only.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { logger } from '@/lib/logger'
import { validateUUID } from '@/lib/validation'
import { canonicalId, type Category, type CategoryKind, type MatchReading } from '@/lib/matching/reading/rules'
import { mergeCategory, unmergeCategory } from '@/lib/matching/reading/store'

const log = logger.child({ action: 'admin.matching.categories' })

export const GET = withAuth(
  async () => {
    const admin = createAdminClient()
    const [cats, readings] = await Promise.all([
      admin.from('match_categories').select('id, kind, label, key, source, merged_into, created_at').order('label'),
      admin.from('member_match_readings').select('reading').not('reading', 'is', null),
    ])
    if (cats.error || readings.error) {
      log.error('Load failed', { errorMessage: (cats.error ?? readings.error)?.message })
      return NextResponse.json({ error: 'Could not load the categories.' }, { status: 500 })
    }
    const categories = (cats.data ?? []) as Array<{ id: string; kind: string; label: string; key: string; source: string; merged_into: string | null; created_at: string }>
    const byId = new Map<string, Category>(categories.map(c => [c.id, { id: c.id, kind: c.kind as CategoryKind, label: c.label, key: c.key, merged_into: c.merged_into }]))

    // Members per category, counted on the category a merge leads to.
    const members = new Map<string, number>()
    for (const r of (readings.data ?? []) as Array<{ reading: MatchReading }>) {
      const ids = new Set<string>()
      for (const sideKey of ['own', 'wants'] as const) {
        const side = r.reading?.[sideKey]
        for (const id of [...(side?.industries ?? []), ...(side?.roles ?? [])]) {
          const c = canonicalId(id, byId)
          if (c) ids.add(c)
        }
      }
      for (const id of ids) members.set(id, (members.get(id) ?? 0) + 1)
    }

    return NextResponse.json({
      categories: categories.map(c => ({
        id: c.id,
        kind: c.kind,
        label: c.label,
        source: c.source,
        mergedInto: c.merged_into,
        createdAt: c.created_at,
        members: members.get(c.id) ?? 0,
      })),
    })
  },
  { requireAdmin: true, skipGHLCheck: true },
)

export const POST = withAuth(
  async (req: NextRequest) => {
    const body = (await req.json().catch(() => null)) as { fromId?: unknown; intoId?: unknown } | null
    const fromId = typeof body?.fromId === 'string' ? body.fromId : ''
    const intoId = typeof body?.intoId === 'string' ? body.intoId : ''
    if (!validateUUID(fromId, 'fromId').valid) return NextResponse.json({ error: 'Choose a category.' }, { status: 400 })
    const admin = createAdminClient()
    if (body?.intoId === null) {
      const undone = await unmergeCategory(admin, fromId)
      if (!undone.ok) return NextResponse.json({ error: undone.reason }, { status: 400 })
      log.info('Undid a merge', { metadata: { fromId } })
      return NextResponse.json({ ok: true })
    }
    if (!validateUUID(intoId, 'intoId').valid) return NextResponse.json({ error: 'Choose two categories.' }, { status: 400 })
    const result = await mergeCategory(admin, fromId, intoId)
    if (!result.ok) return NextResponse.json({ error: result.reason }, { status: 400 })
    log.info('Merged categories', { metadata: { fromId, intoId } })
    return NextResponse.json({ ok: true })
  },
  { requireAdmin: true, skipGHLCheck: true },
)
