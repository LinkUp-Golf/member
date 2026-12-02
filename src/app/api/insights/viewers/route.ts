export const dynamic = 'force-dynamic'

// Dashboard-only viewers, kept by address. Admins only.
//   GET                      → { viewers: [{ email, name, created_at }] }
//   POST   { email, name? }  → adds one
//   DELETE ?email=           → removes one
// A viewer signs in like anyone else (any GHL contact may) and sees the
// dashboard, read-only, without member names. Admins see it without being
// listed here.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import type { AuthContext } from '@/lib/auth/types'
import { validateEmail } from '@/lib/validation'
import { normaliseEmail } from '@/lib/insights/server'

const MAX_NAME = 80

export const GET = withAdminAuth(async () => {
  const admin = createAdminClient()
  const { data, error } = await admin.from('dashboard_viewers').select('email, name, created_at').order('created_at')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ viewers: data ?? [] })
})

export const POST = withAdminAuth(async (req: NextRequest, ctx: AuthContext) => {
  const body = await req.json().catch(() => null)
  const email = typeof body?.email === 'string' ? normaliseEmail(body.email) : ''
  if (!validateEmail(email).valid) return NextResponse.json({ error: 'Enter a valid email address' }, { status: 400 })
  const name = typeof body?.name === 'string' ? body.name.trim().slice(0, MAX_NAME) || null : null

  const admin = createAdminClient()
  const { data, error } = await admin
    .from('dashboard_viewers')
    .upsert({ email, name, granted_by: ctx.memberId })
    .select('email, name, created_at')
    .single()
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ viewer: data })
})

export const DELETE = withAdminAuth(async (req: NextRequest) => {
  const email = normaliseEmail(req.nextUrl.searchParams.get('email') ?? '')
  if (!email) return NextResponse.json({ error: 'email is required' }, { status: 400 })
  const admin = createAdminClient()
  const { error } = await admin.from('dashboard_viewers').delete().eq('email', email)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
})
