export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store' // else Supabase reads are cached for a year (CLAUDE.md, gotcha 7)

// GET/POST /api/email/introductions?t=<token>
// Stops the "Members helping members" emails and their reminder for one member,
// and nothing else LinkUp sends (Greg, 2026-12-31). Public, reached from an
// inbox: the token is the one in that member's own email. Like
// /api/email/unsubscribe it acts on the link itself; the page has a button to
// start them again (POST ?undo=1). A bare POST is a mail app's own unsubscribe
// button (RFC 8058) and answers 200 whatever happens.

import { NextResponse, type NextRequest } from 'next/server'
import { logger } from '@/lib/logger'
import { introOptOutPage } from '@/lib/player-introductions/rules'
import { setIntroOptOut } from '@/lib/player-introductions/store'
import { createAdminClient } from '@/lib/supabase-server'

async function set(req: NextRequest, optedOut: boolean): Promise<boolean> {
  try {
    return await setIntroOptOut(createAdminClient(), req.nextUrl.searchParams.get('t') ?? '', optedOut)
  } catch (err) {
    logger.error('Introduction email choice could not be saved', { action: 'player_introductions.opt_out', errorMessage: String(err) })
    return false
  }
}

const page = (state: 'stopped' | 'started' | 'failed', token: string) =>
  new NextResponse(introOptOutPage(state, token), {
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Robots-Tag': 'noindex' },
  })

export async function GET(req: NextRequest) {
  return page((await set(req, true)) ? 'stopped' : 'failed', req.nextUrl.searchParams.get('t') ?? '')
}

export async function POST(req: NextRequest) {
  if (req.nextUrl.searchParams.get('undo') === '1') {
    return page((await set(req, false)) ? 'started' : 'failed', req.nextUrl.searchParams.get('t') ?? '')
  }
  return NextResponse.json({ stopped: await set(req, true) })
}
