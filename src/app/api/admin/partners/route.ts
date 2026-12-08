export const dynamic = 'force-dynamic'

// GET /api/admin/partners?partner=babesgolf             → { codes, trials }
// GET /api/admin/partners?partner=babesgolf&format=csv  → the sign-ups as a CSV
//   For Admin → Partners. The CSV is what Greg sends the partner (name,
//   email, phone, signed up, code, events joined; his columns, 2026-12-07).
// POST /api/admin/partners { partner, code, issued_on? }
//   Adds a monthly code, usable for 30 days from issued_on (today if not given).
// Admins only. Rules: src/lib/partners/trial.ts.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { codeValidUntil, partnerConfig, trialReportCsv } from '@/lib/partners/trial'
import { loadPartnerTrials } from '@/lib/partners/report'
import type { AuthContext } from '@/lib/auth/types'

const CODE_COLUMNS = 'id, partner, code, issued_on, valid_until, created_at'

export const GET = withAdminAuth(async (req: NextRequest, _ctx: AuthContext) => {
  const partner = partnerConfig(req.nextUrl.searchParams.get('partner') ?? 'babesgolf')
  if (!partner) return NextResponse.json({ error: 'Unknown partner' }, { status: 404 })
  const admin = createAdminClient()

  try {
    const trials = await loadPartnerTrials(admin, partner.key)

    if (req.nextUrl.searchParams.get('format') === 'csv') {
      const day = todayAtVenue(AVIARA_TIMEZONE)
      return new NextResponse(`﻿${trialReportCsv(trials)}`, {
        headers: {
          'Content-Type': 'text/csv; charset=utf-8',
          'Content-Disposition': `attachment; filename="${partner.key}-signups-${day}.csv"`,
          'Cache-Control': 'no-store',
        },
      })
    }

    const { data: codes, error } = await admin
      .from('partner_trial_codes')
      .select(CODE_COLUMNS)
      .eq('partner', partner.key)
      .order('issued_on', { ascending: false })
    if (error) throw new Error(`codes: ${error.message}`)
    const uses = new Map<string, number>()
    for (const t of trials) uses.set(t.code.trim().toLowerCase(), (uses.get(t.code.trim().toLowerCase()) ?? 0) + 1)

    return NextResponse.json({
      partner: { key: partner.key, name: partner.name, join_path: `/join/${partner.key}` },
      today: todayAtVenue(AVIARA_TIMEZONE),
      codes: (codes ?? []).map(c => ({ ...c, uses: uses.get((c.code as string).trim().toLowerCase()) ?? 0 })),
      trials,
    })
  } catch (err) {
    return NextResponse.json({ error: err instanceof Error ? err.message : 'Could not load' }, { status: 500 })
  }
})

export const POST = withAdminAuth(async (req: NextRequest, ctx: AuthContext) => {
  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>
  const partner = partnerConfig(typeof body.partner === 'string' ? body.partner : 'babesgolf')
  if (!partner) return NextResponse.json({ error: 'Unknown partner' }, { status: 404 })
  const code = typeof body.code === 'string' ? body.code.trim().slice(0, 60) : ''
  if (!/^[A-Za-z0-9][A-Za-z0-9-_]{2,}$/.test(code)) {
    return NextResponse.json({ error: 'A code is at least 3 letters, numbers or dashes, with no spaces (e.g. BabesGolf-Jan-27).' }, { status: 400 })
  }
  const issuedOn = typeof body.issued_on === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(body.issued_on)
    ? body.issued_on
    : todayAtVenue(AVIARA_TIMEZONE)

  const { data, error } = await createAdminClient()
    .from('partner_trial_codes')
    .insert({ partner: partner.key, code, issued_on: issuedOn, valid_until: codeValidUntil(issuedOn), created_by: ctx.memberId })
    .select(CODE_COLUMNS)
    .single()
  if (error) {
    const taken = error.code === '23505'
    return NextResponse.json({ error: taken ? 'That code already exists.' : error.message }, { status: taken ? 409 : 500 })
  }
  return NextResponse.json({ code: { ...data, uses: 0 } })
})
