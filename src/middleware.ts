// ============================================================
// LinkUp Golf — Next.js Middleware (Edge Runtime)
// Runs on every matched request. Responsibilities:
//   1. Attach correlation ID to every request
//   2. Supabase session refresh
//   3. Redirect unauthenticated users to /login
//   4. Guard /admin routes with is_admin DB check
//   5. Send a guest (signed in, no membership) to /become-a-member from
//      every page that isn't theirs — see @/lib/auth/guest-paths
//
// NOTE: GHL tag re-validation is NOT done here (Edge runtime
// has no persistent cache). It is enforced per-request in
// API routes via withAuth() in src/lib/auth/with-auth.ts.
// ============================================================

import { createServerClient, type CookieOptions } from '@supabase/ssr'
import { NextResponse, type NextRequest } from 'next/server'
import { decryptOverrides } from 'flags'
import { DEFAULT_LANDING_PATH } from '@/lib/constants'
import { MEMBERS_SEE_HOSTS } from '@/lib/hosts/profile'
import { isGuestOnly } from '@/lib/ghl/tags'
import { BECOME_A_MEMBER_PATH, isOpenToGuests } from '@/lib/auth/guest-paths'
import { FORMER_MEMBER_LANDING_PATH, isClosedToFormerMember, isFormerMember } from '@/lib/auth/former-member'

const PUBLIC_ROUTES = [
  '/login',
  '/join',                         // also /join/<partner>, a partner's free-month sign-up
  '/api/join/',                   // that sign-up's POST; the code is its only credential
  '/play',                         // the website's calendar picture: sends each visitor on (src/lib/nav/website-play.ts)
  '/install',
  '/auth/error',
  '/auth/confirm',                // admin-generated copy-paste magic links (token_hash verify)
  '/auth/switch-account',         // shown by /auth/confirm when the device is already signed in
  '/membership-required',
  '/api/auth/magic-link',         // step one of signing in: emails a code
  '/api/auth/verify-code',        // step two: checks it and sets the session
  '/api/auth/callback',           // Supabase redirects here after magic link click
  '/api/auth/signout',            // clears session cookie server-side
  '/robots.txt',                  // crawlers must reach it to read it (src/app/robots.ts)
  '/api/version',                 // which build is deployed (UpdateWatcher); a commit hash, nothing more
  '/update-card',                 // new card for a failed membership payment: signed link or Stripe session
  '/api/update-card',             // that page's POST; checks the same
  '/api/webhooks',                // GHL and Resend webhooks: secured by signature, not session
  '/api/tee-sheet-sync',          // the Chrome extension: checks its own code (src/lib/tee-sheet/sync.ts)
  '/api/email/introductions',     // stops the introduction emails; the token in that email is the only credential
  '/api/email/unsubscribe',       // reached from an inbox; the signed token is the only credential
  '/api/email/calendar',          // a round email's "Apple" .ics link; signed token, reads nothing
  // Vercel calls crons with `Authorization: Bearer <CRON_SECRET>` and no
  // session, so a cron behind the sign-in redirect never runs. The route checks
  // the secret itself. Only the five below so far: the other older crons have been behind
  // the redirect all along, and opening them at once changes what production
  // does (see docs/decisions.md, 2026-11-28).
  '/api/cron/slot-release-notices',
  '/api/cron/event-unconfirmed-warnings', // checks CRON_SECRET itself
  '/api/cron/tee-sheet-reminders',        // checks CRON_SECRET itself
  '/api/cron/host-member-reviews',        // checks CRON_SECRET itself; Greg, 2026-12-05
  '/api/cron/partner-trials',             // checks CRON_SECRET itself; Greg, 2026-12-07
  '/api/cron/host-assessments',           // checks CRON_SECRET itself; Greg, 2026-12-20
  '/api/cron/external-outreach-renewals', // checks CRON_SECRET itself; Greg, 2026-12-12
  '/api/cron/booking-reminders',          // checks CRON_SECRET itself; opened 2026-11-28 (Greg)
  '/api/cron/ai-visibility',              // checks CRON_SECRET itself; 2026-12-02
  '/api/cron/event-contact-lists',        // checks CRON_SECRET itself; 2026-12-02 (Greg)
  '/api/cron/host-notes',                 // checks CRON_SECRET itself; Greg, 2026-12-31
  '/api/cron/monthly-schedule',           // checks CRON_SECRET itself; Greg, 2026-12-20
  '/api/cron/revenue-forecast',           // checks CRON_SECRET itself; Greg, 2026-12-23
  '/api/.well-known/vercel/flags', // Vercel toolbar flag discovery (public by design)
  '/.well-known/vercel/flags',    // RFC 8615 path the toolbar actually fetches
]

const ADMIN_ROUTES = ['/admin']

// The referral-partner workspace. Access is owning a referral_partners row,
// which is what approving a partner application creates — there's no role
// column, the same way /admin keys off members.is_admin.
const PARTNER_ROUTES = ['/partner']

// The host workspace. Access is owning a hosts row, created when an admin
// approves a host application — same row-is-the-role model as /partner.
// Meet Our Hosts is hosts only until MEMBERS_SEE_HOSTS is switched on.
const HOST_ROUTES = MEMBERS_SEE_HOSTS ? ['/host'] : ['/host', '/meet-the-hosts']

// The business dashboard. Its own layout is the gate (admins, and the
// dashboard-only viewers in dashboard_viewers, who may hold no membership).
const INSIGHTS_ROUTES = ['/insights']

// Workspaces with gates of their own (above), and the API, which gates guests
// itself in withAuth. The guest redirect is for the member app's pages.
const NOT_GUEST_GATED = ['/api', ...ADMIN_ROUTES, ...PARTNER_ROUTES, ...HOST_ROUTES, ...INSIGHTS_ROUTES]

export async function middleware(request: NextRequest) {
  const pathname = request.nextUrl.pathname

  // Service-worker assets: importScripts() cannot follow redirects, so pass
  // these through before any auth logic runs. The matcher already excludes
  // them, but this guards against edge cases (e.g. cached middleware bundle).
  if (/^\/(sw\.js|worker-|workbox-)/.test(pathname)) {
    return NextResponse.next()
  }

  const requestId = crypto.randomUUID()

  // Guard: if Supabase env vars are missing, skip auth and let the request through.
  // This prevents a hard crash in the edge runtime when env vars are not yet configured.
  if (!process.env.NEXT_PUBLIC_SUPABASE_URL || !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY) {
    console.error('Middleware: Missing Supabase env vars — skipping auth checks')
    return NextResponse.next()
  }

  let response = NextResponse.next({
    request: { headers: request.headers },
  })

  // Attach correlation ID so it propagates to API responses and logs
  response.headers.set('X-Request-Id', requestId)

  try {
    const supabase = createServerClient(
      process.env.NEXT_PUBLIC_SUPABASE_URL,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
      {
        cookies: {
          get(name: string) {
            return request.cookies.get(name)?.value
          },
          set(name: string, value: string, options: CookieOptions) {
            request.cookies.set({ name, value, ...options })
            response = NextResponse.next({ request: { headers: request.headers } })
            response.headers.set('X-Request-Id', requestId)
            response.cookies.set({ name, value, ...options })
          },
          remove(name: string, options: CookieOptions) {
            request.cookies.set({ name, value: '', ...options })
            response = NextResponse.next({ request: { headers: request.headers } })
            response.headers.set('X-Request-Id', requestId)
            response.cookies.set({ name, value: '', ...options })
          },
        },
      }
    )

    // Refresh session (also validates JWT signature via Supabase)
    const { data: { user } } = await supabase.auth.getUser()

    // ---- Public routes ---------------------------------------
    if (PUBLIC_ROUTES.some(route => pathname.startsWith(route))) {
      // Already authenticated → redirect away from login page
      if (user && pathname === '/login') {
        const redirectResponse = NextResponse.redirect(new URL(DEFAULT_LANDING_PATH, request.url))
        redirectResponse.headers.set('X-Request-Id', requestId)
        return redirectResponse
      }
      return response
    }

    // ---- Unauthenticated: redirect to login ------------------
    // No `redirectTo`: signing back in always lands on DEFAULT_LANDING_PATH,
    // never on the page the session happened to expire on.
    if (!user) {
      const loginUrl = new URL('/login', request.url)
      const redirectResponse = NextResponse.redirect(loginUrl)
      redirectResponse.headers.set('X-Request-Id', requestId)
      return redirectResponse
    }

    // ---- Guests: only their own pages ------------------------
    // Server-side, before the page renders — an overlay drawn over the page
    // could be deleted in dev tools; a redirect can't. Fails open on a DB
    // error: locking every member out of the app over a blip is the worse
    // outcome, and the API still refuses a guest on its own (withAuth).
    if (
      !NOT_GUEST_GATED.some(route => pathname.startsWith(route)) &&
      !isOpenToGuests(pathname, request.nextUrl.searchParams.get('tab'))
    ) {
      const { data: member } = await supabase
        .from('members')
        .select('is_admin, ghl_tags, membership_status')
        .eq('id', user.id)
        .single()

      // A former member isn't a guest: they keep the member app, less its
      // members-only pages, while they have a round ahead. When they have none
      // the first API call the page makes signs them out (withAuth answers
      // 403 MEMBERSHIP_REVOKED), so the middleware doesn't query bookings on
      // every page load to find that out first.
      if (isFormerMember(member)) {
        if (isClosedToFormerMember(pathname, request.nextUrl.searchParams.get('tab'))) {
          const redirectResponse = NextResponse.redirect(new URL(FORMER_MEMBER_LANDING_PATH, request.url))
          redirectResponse.headers.set('X-Request-Id', requestId)
          return redirectResponse
        }
      } else if (member && !member.is_admin && isGuestOnly(member.ghl_tags ?? [])) {
        const redirectResponse = NextResponse.redirect(new URL(BECOME_A_MEMBER_PATH, request.url))
        redirectResponse.headers.set('X-Request-Id', requestId)
        return redirectResponse
      }
    }

    // ---- Admin routes: enforce is_admin ----------------------
    if (user && ADMIN_ROUTES.some(route => pathname.startsWith(route))) {
      const { data: member, error: memberError } = await supabase
        .from('members')
        .select('is_admin')
        .eq('id', user.id)
        .single()

      if (memberError) {
        // DB query failed (network blip, cold start, etc.) — retry once
        // before making an access decision to avoid false denials.
        const { data: retried, error: retryError } = await supabase
          .from('members')
          .select('is_admin')
          .eq('id', user.id)
          .single()

        if (retryError || !retried?.is_admin) {
          const redirectResponse = NextResponse.redirect(new URL(DEFAULT_LANDING_PATH, request.url))
          redirectResponse.headers.set('X-Request-Id', requestId)
          return redirectResponse
        }
      } else if (!member?.is_admin) {
        const redirectResponse = NextResponse.redirect(new URL(DEFAULT_LANDING_PATH, request.url))
        redirectResponse.headers.set('X-Request-Id', requestId)
        return redirectResponse
      }
    }

    // ---- Partner routes: must own a referral_partners row ----
    if (user && PARTNER_ROUTES.some(route => pathname.startsWith(route))) {
      const { data: partner, error: partnerError } = await supabase
        .from('referral_partners')
        .select('id')
        .eq('member_id', user.id)
        .maybeSingle()

      // Retry once on a DB error before denying, mirroring the admin gate —
      // a cold start shouldn't look like a revoked role.
      if (partnerError) {
        const { data: retried, error: retryError } = await supabase
          .from('referral_partners')
          .select('id')
          .eq('member_id', user.id)
          .maybeSingle()

        if (retryError || !retried) {
          const redirectResponse = NextResponse.redirect(new URL('/more/referral-partner', request.url))
          redirectResponse.headers.set('X-Request-Id', requestId)
          return redirectResponse
        }
      } else if (!partner) {
        // Not a partner — send them to the page where they can apply.
        const redirectResponse = NextResponse.redirect(new URL('/more/referral-partner', request.url))
        redirectResponse.headers.set('X-Request-Id', requestId)
        return redirectResponse
      }
    }

    // ---- Host routes: must own a hosts row -------------------
    if (user && HOST_ROUTES.some(route => pathname.startsWith(route))) {
      const { data: host, error: hostError } = await supabase
        .from('hosts')
        .select('id')
        .eq('member_id', user.id)
          .eq('status', 'active')
        .maybeSingle()

      // Retry once on a DB error before denying, mirroring the admin/partner
      // gates — a cold start shouldn't look like a revoked role.
      if (hostError) {
        const { data: retried, error: retryError } = await supabase
          .from('hosts')
          .select('id')
          .eq('member_id', user.id)
          .eq('status', 'active')
          .maybeSingle()

        if (retryError || !retried) {
          const redirectResponse = NextResponse.redirect(new URL('/more', request.url))
          redirectResponse.headers.set('X-Request-Id', requestId)
          return redirectResponse
        }
      } else if (!host) {
        // Not a host. Becoming one is Greg's call, by the GHL host tag (2026-12-05).
        const redirectResponse = NextResponse.redirect(new URL('/more', request.url))
        redirectResponse.headers.set('X-Request-Id', requestId)
        return redirectResponse
      }
    }
  } catch (err) {
    console.error('Middleware error:', err)
    // Fall through: let the request continue rather than crashing the edge worker.
    // The page/API route will enforce its own auth checks.
  }

  // ---- Feature flag cookies ------------------------------------
  // Decrypt any Vercel toolbar overrides, then stamp plain cookies so
  // client components can read flag values synchronously.
  await stampFeatureFlags(request, response)

  return response
}

const FLAG_COOKIE_OPTIONS = {
  httpOnly: false, // must be readable by client JS
  sameSite: 'lax' as const,
  path: '/',
  maxAge: 60 * 5, // re-evaluate every 5 minutes
}

async function stampFeatureFlags(request: NextRequest, response: NextResponse) {
  // Read Vercel toolbar override cookie (encrypted with FLAGS_SECRET)
  let overrides: Record<string, unknown> = {}
  const encryptedOverrides = request.cookies.get('vercel-flag-overrides')?.value
  if (encryptedOverrides && process.env.FLAGS_SECRET) {
    try {
      overrides = (await decryptOverrides(
        encryptedOverrides,
        process.env.FLAGS_SECRET
      )) ?? {}
    } catch {
      // Invalid or expired override cookie — ignore it
    }
  }

  // Evaluate each flag: override wins, then env var default
  const focusLinkups = 'focus-linkups' in overrides
    ? Boolean(overrides['focus-linkups'])
    : process.env.NEXT_PUBLIC_FEATURE_FOCUS_LINKUPS !== 'false'

  response.cookies.set('ff_focus_linkups', focusLinkups ? '1' : '0', FLAG_COOKIE_OPTIONS)
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|icons|manifest.json|sw.js|worker-|mockServiceWorker.js|workbox-|.*\\.(?:webp|png|jpg|jpeg|svg|gif|ico|woff2?|ttf|eot|otf|mp4|mp3|pdf)).*)',
  ],
}
