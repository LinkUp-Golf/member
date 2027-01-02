// GET /play: the website's booking calendar picture links here. Signed-in
// people go to the calendar, everyone else to the sign-up page (rule and why:
// src/lib/nav/website-play.ts). Public in the middleware, and reads nothing but
// whether there is a session.

import { NextResponse, type NextRequest } from 'next/server'
import { cookies } from 'next/headers'
import { createRouteHandlerClient } from '@/lib/supabase-server'
import { DEVICE_COOKIE } from '@/lib/auth/trusted-device'
import { websitePlayTarget } from '@/lib/nav/website-play'

export const dynamic = 'force-dynamic'

export async function GET(req: NextRequest) {
  const { data: { user } } = await createRouteHandlerClient(cookies()).auth.getUser()
  const target = websitePlayTarget({
    signedIn: !!user,
    knownDevice: req.cookies.has(DEVICE_COOKIE),
  })
  const res = NextResponse.redirect(new URL(target, req.url), 307)
  res.headers.set('Cache-Control', 'no-store')
  return res
}
