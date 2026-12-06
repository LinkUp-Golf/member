export const dynamic = 'force-dynamic'

// PATCH /api/admin/communities/[id] { name?, membership_tag?, timezone?, active? }
//   Edits a community. Admins only. (Until 2026-12-06 this appointed the
//   community's Captain; see the git tag captain-model.)

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { validateUUID } from '@/lib/validation'
import { communityInput } from '@/lib/communities/admin'
import type { AuthContext } from '@/lib/auth/types'

function idFrom(req: NextRequest): string {
  return req.nextUrl.pathname.split('/').filter(Boolean).pop() ?? ''
}

export const PATCH = withAdminAuth(async (req: NextRequest, _ctx: AuthContext) => {
  const id = idFrom(req)
  if (!validateUUID(id, 'id').valid) return NextResponse.json({ error: 'Unknown community' }, { status: 400 })

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const parsed = communityInput(body, false)
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 })

  const { data, error } = await createAdminClient()
    .from('communities')
    .update(parsed.value)
    .eq('id', id)
    .select('id, name, slug, timezone, membership_tag, active')
    .maybeSingle()

  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  if (!data) return NextResponse.json({ error: 'Unknown community' }, { status: 404 })
  return NextResponse.json({ community: data })
})
