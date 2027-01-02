# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code), and to any AI coding tool, when working with code in this repository.

**New to the project? Start with [`docs/HANDOVER.md`](docs/HANDOVER.md)**: the outside services and their dashboard setup, environments, how to ship, what's unfinished, and access to hand over. **[`docs/decisions.md`](docs/decisions.md)** records why things are the way they are. Read it before reversing something that looks odd. **[`docs/code-map.md`](docs/code-map.md)** is a generated index of every file. When you change a feature, update its section here, and add a `docs/decisions.md` entry if it rests on a judgment call.

## Project Overview

**LinkUp Golf** is a Next.js-based progressive web app (PWA) for managing golf club memberships, bookings, messaging, and community features. The backend uses Supabase (PostgreSQL + Auth) with Go High Level (GHL) integration for contact/booking management.

## Tech Stack

- **Framework**: Next.js 14.2.3 (App Router)
- **Language**: TypeScript 5
- **UI**: React 18, Tailwind CSS 3.4.1, custom brand colors; Recharts 3 (admin analytics charts only)
- **State Management**: React Context (`AuthContext`, `ProfileContext`, `SessionProvider`). NOTE: `zustand` is still in `package.json` but is no longer used — auth state moved to Context.
- **Database**: Supabase (PostgreSQL + Auth)
- **External APIs**: Go High Level (GHL) for contacts/bookings
- **PWA**: next-pwa 5.6.0 (offline support, service worker caching)
- **Testing**: Vitest (`vitest run`) + MSW; unit tests in `src/__tests__/`
- **Fonts**: Lexend Deca (`--font-lexend`) and Caveat Brush (`--font-caveat`), loaded via `next/font/local` in `src/app/layout.tsx`
- **Notifications**: Web Push (VAPID keys)
- **Payments**: Stripe (`stripe`, server only) — only for invoicing late-cancellation fees; rounds themselves are still paid through GHL checkout or at the club

## Key Commands

```bash
# Development
npm run dev              # Start dev server (http://localhost:3000)

# Build & Deploy
npm run build           # Build for production
npm start              # Run production server

# Code Quality
npm run lint           # Run ESLint
npm test               # Run Vitest suite once
npm run test:watch     # Vitest watch mode
npm run test:coverage  # Vitest with coverage

# Database (Supabase CLI)
npm run db:push        # Apply migrations
npm run db:reset       # Reset local DB
npm run db:migration   # Create a new migration
npm run db:status      # List migration status

# Utilities
npm run generate-vapid # Generate VAPID keys for push notifications
npm run analyze        # Bundle analysis build (ANALYZE=true)
npm run docs:map       # Regenerate docs/code-map.md from file header comments
```

### Running Tests

```bash
npm test            # Run the Vitest suite once
npm run test:watch  # Watch mode
npm run test:coverage # Coverage report
```

Vitest + MSW are configured (`vitest.config.ts`, setup in `src/__tests__/setup.ts`).
Unit tests live in `src/__tests__/` (57 files, about 800 tests) and cover the
pure rule modules in `src/lib/` — cancellation policy, booking rules, matching,
email template, notifications, GHL validator, cache, errors. A rule module's
tests are its spec. Coverage reporting is configured for `src/lib/auth/**`,
`src/lib/cache/**`, `src/lib/logger/**`, `src/lib/errors/**`. There is no CI
pipeline — run `npm run lint`, `npm test`, and `npm run build` locally before
pushing.

## Architecture

### Route Structure

The App Router, with route groups. This is the shape; **`docs/code-map.md` lists every page, route, library file and migration with a one-line description** (regenerate it with `npm run docs:map`).

```
src/app/
├── (app)/        # Signed-in members and guests
│   ├── home/  members/[id]  messages/[id] + new/  book/ + invitations/[id]
│   └── more/     # profile, settings, payments (cancellation fees), match-profile
│                 # (Curated Introductions), notifications, announcements, promotions,
│                 # events, focus-linkups, referrals, referral-partner,
│                 # install
├── (admin)/admin/  # is_admin only (middleware): analytics, announcements, bookings,
│                   # credits, events, focus-linkups, golf-events (labelled "Courses"),
│                   # hosts/[id], matching, members, messaging, promotions,
│                   # referrals/[id], reports/nonprofits, reviews
├── (host)/host/    # Hosts: dashboard, events (calendar events), rounds (Past rounds), credits
├── (partner)/partner/  # Referral partners: referrals, submissions (CSV), payments, credits
├── (auth)/login/   # Sign-in: email, then the emailed code
├── auth/           # confirm, error (the sign-in callback is /api/auth/callback)
├── become-a-member/  membership-required/  install/  offline/
├── .well-known/vercel/flags  # Vercel toolbar flag discovery
└── api/            # 172 routes: admin/*, auth/*, bookings/*, cancellation-fees/*,
                    # conversations/*, courses/*, credits/*, cron/* (7, see vercel.json),
                    # email/*, events/*, focus-linkups/*, host/*,
                    # hosted-events/*, match-survey, members/*, notifications/*,
                    # partner/*, profile/*, promotions/*, push/*, recommendations/*,
                    # referral-partner/*, referrals/*, surveys/*,
                    # webhooks/{ghl, ghl/bookings, resend, stripe}
```

### Authentication & Authorization

- **Sign-in is a 6-digit emailed code** (2026-11-30): `POST /api/auth/magic-link` checks access (`checkSignInAccess`), emails the code through Resend (`login-code-email.ts`: no link, and past the unsubscribe list) and sets a challenge cookie; `POST /api/auth/verify-code` spends it and sets the session in cookies (`signIn`, both in `src/lib/auth/sign-in.ts`). **Never return a `token_hash` or any sign-in token to a browser**: the route did until then, so typing a member's email signed you in as them. A code lasts 10 minutes and 5 tries, works once and only in the browser that asked, 5 per 15 minutes and 20 a day per address (`login-code.ts`; `login_codes` and its two locking SQL functions, `20261130000001`). **A device that used a code is remembered for 90 days** for that member at that email, never for an admin (`trusted-device.ts`, `trusted_devices`, httpOnly `linkup_device` cookie; only hashes are stored); signing out keeps it, an admin-generated link doesn't create it. `/api/auth/callback` stays for links already emailed. No `RESEND_API_KEY`, no new sign-ins (502) except admin-generated links
- **Session management**: Supabase Auth (cookies), surfaced to the client via React Context (`SessionProvider` / `AuthContext` / `ProfileContext`)
- **API route gate**: `withAuth()` / `withAdminAuth()` HOC (`src/lib/auth/with-auth.ts`) wraps authenticated routes — session → rate limit → member row (cached) → admin check → live GHL membership re-validation (fail-secure). **GHL unreachable is not a sign-out** (2026-11-29): the request gets 503 `GHL_UNAVAILABLE` and the session stays; only a contact that's really gone, or a lost membership, answers 403 `MEMBERSHIP_REVOKED`. **A missing contact id is re-found by email first** (`repairContactId`, `src/lib/sync/contact-repair.ts`, also used by the members sync): GHL gives merged or re-added contacts a new id, and answers the old one with 400 "Contact not found" — `isContactNotFoundError` in `src/lib/ghl/client.ts` reads that, which checking for 404 alone never did
- **Middleware** (`src/middleware.ts`):
  - Refreshes Supabase session on every request
  - Redirects unauthenticated users to `/login` (except public routes)
  - Checks `is_admin` flag for `/admin/*` routes (retries once on DB error)
  - Skips public routes (`PUBLIC_ROUTES`): `/login`, `/install`, `/auth/*`, `/api/webhooks`, `/api/auth/*`
- **RLS enforcement**: Supabase Row-Level Security protects data at the database level
- **An email changed in GHL moves the sign-in** (2026-11-30): `upsertMember` calls `moveSignInEmail` (`src/lib/sync/sign-in-email.ts`) when the contact's email differs from the row's; if it can't move (another member's, or the member is an admin) the row keeps the old address, and the refusal's reason comes back as the sync result's `warning`, which **Sync from GHL** lists with its errors (2026-12-12: Ken Hamlet's move was refused silently, sync after sync). An empty login holding the new address is deleted, or, if Supabase won't delete it, moved to `released-<id>@linkup.invalid`. The sign-in gate and admin login links call `adoptChangedEmail` (`src/lib/sync/email-change.ts`) before an unknown address could become an empty second account; the bulk sync looks up by `ghl_contact_id` before email. A sign-in that ends with no member row is signed out to `/auth/error?reason=no_account`
- **Admin-generated login links** (`/auth/confirm`): opened on a device that's already signed in, the link is **not** verified straight away — `/auth/switch-account` asks first (copy it for an Incognito tab or the member, or sign out and continue, which returns with `switch=1`). The single-use token is spent only after that. Opening a member's link on an admin's own phone used to replace the admin's session silently and leave the browser client disagreeing with the server
- **Admin layout gates on the server's word**: `src/components/admin/AdminShell.tsx` (the admin layout, and `/insights` for admins, so it wears the admin menu) redirects only a loaded profile that isn't an admin's (the middleware already checked `is_admin` from the cookie session); it no longer bounces anyone the browser Supabase client doesn't report as signed in, and a profile that fails to load shows a retry rather than a redirect
- **Former members** (`src/lib/auth/former-member.ts`, client's rule 2026-11-27): a member left with no access or role tag in GHL (e.g. `member-active-SD` removed) is synced to `membership_status = 'cancelled'` (`FORMER_MEMBER_STATUS`, no migration: the enum always had it), keeping `home_course_id`. That takes them off the directory and every `active` list at once (the sync also clears the cached directory). While they have a round ahead (a booking seat they hold or are named on, or a hosted-round reservation, today or later at the venue) they keep the app except booking, member chat, Refer a Member and Curated Introductions (`isClosedToFormerMember` for pages, in the middleware and `GuestRedirect`; `isApiClosedToFormerMember` in `withAuth`). After the day of the last one: `withAuth` answers 403 `MEMBERSHIP_REVOKED` (the client signs out) and all three sign-in paths refuse them. A never-member contact is still a guest. **The member directory (`GET /api/members`) lists only rows carrying the community's `membership_tag`** (`member-active-SD`; `src/lib/members/directory.ts`, 2026-12-03), so an old access tag (`nbd client`, `avi member - active`) keeps app access but not a place in the directory. The nightly sync searches GHL tags in lower case (its tag search is case-exact) and reconciles removed tags before importing. `withAuth` also re-syncs the member row when GHL's live tags show a membership began or ended, so this doesn't wait for the webhook or the nightly reconcile. The GHL contact webhook takes `x-linkup-secret: <GHL_WEBHOOK_SECRET>` (`src/lib/ghl/contact-webhook.ts`), since a GHL workflow can't sign an HMAC
- **Stale tabs reload themselves**: `UpdateWatcher` (root layout) compares the build a page was loaded with (`NEXT_PUBLIC_VERCEL_GIT_COMMIT_SHA`) with `GET /api/version` on focus and every 15 minutes, and reloads at the next screen change once per deployed build. Without it, a tab or installed app left open across a deploy kept running the old code until a hard refresh
- **Old home-screen icons open on Book** (2026-11-27): `start_url` has been `/book` since 2026-08-14, but phones keep the manifest they copied at install, so an icon added earlier still opens `/home`. `LaunchRedirect` (`(app)` layout; rule `launchRedirect` in `src/lib/nav/launch.ts`, tested) sends the installed app's first page load at `/home` to `/book`. Home from the menu, a reload, back/forward and a browser tab are left alone
- **The website's Play page** (2027-01-01): the booking calendar picture on linkup.golf links to `GET /play` (`src/app/play/route.ts`, public in the middleware), which sends a signed-in visitor to `/calendar`, a signed-out one whose browser holds the `linkup_device` cookie to `/login`, and anyone else to linkup.golf/join. Rule in `src/lib/nav/website-play.ts` (pure, tested in `website-play.test.ts`)

### Database Models

Core entities in `src/types/index.ts`:

- **Member**: User account, linked to Supabase Auth
- **MemberProfile**: Display name, avatar, business info, golf preferences
- **Course**: Golf club
- **CourseMembership**: Access level (home/guest), status (active/pending/expired)
- **Booking**: Tee time reservation
- **PlayHistory**: Record of past rounds
- **Conversation**: DM or group chat
- **Message**: Chat messages
- **Announcement**: Course announcements (moderated)
- **MemberEvent**: Member-organized events with RSVP
- **FocusLinkup**: Industry-specific group rounds
- **Referral**: Member referral tracking
- **Promotion**: Partner promotions/badges

**Enrich patterns**: `MemberWithProfile` joins Member + MemberProfile + Course; `ConversationWithDetails` includes participants & last message.

### State Management

Auth/session state is managed with **React Context** (not Zustand):

- **`SessionProvider`** (`src/components/providers/SessionProvider.tsx`): provides the session + realtime subscription
- **`AuthContext`** (`src/contexts/AuthContext.tsx`): session/user state
- **`ProfileContext`** (`src/contexts/ProfileContext.tsx`): loads member + profile + home course from `GET /api/members/me` (with exponential-backoff retry) — through the server's cookie session, not the browser Supabase client, and whether or not the browser client reports a user. `is_admin` (the More menu's Admin entry) and the Profile screen both read it, so a stalled browser session used to blank the one and hide the other
- Client components consume these via hooks (e.g. `useProfile()`); data is fetched through the `apiClient` singleton (`src/lib/api-client.ts`), not direct Supabase calls.

### Supabase Integration

**Four client factories**, split across two files:

In `src/lib/supabase.ts`:
1. **Browser client** (`createClient()`): For client components, respects RLS

In `src/lib/supabase-server.ts` (server-only):
2. **Server component client** (`createServerComponentClient()`): For Server Components (read-only cookies)
3. **Route handler client** (`createRouteHandlerClient(cookies())`): For API routes (can set/remove cookies)
4. **Admin client** (`createAdminClient()`): Service role key, bypasses RLS (server-side only, never expose; use only behind an auth/webhook/cron gate)

**RLS pattern**: Queries at database layer enforce ownership/access; API routes validate permissions explicitly via `withAuth()`.

### External Integration: Go High Level (GHL)

Centralized in `src/lib/ghl/` (import `@/lib/ghl/client` and `@/lib/ghl/tags`). The
old `src/lib/ghl.ts` / `src/lib/ghl-tags.ts` files are thin re-export shims kept for
backward compatibility — new code should import the `ghl/` subpaths:

- **Authentication**: Bearer token (API key)
- **Key operations**:
  - `getContactByEmail()`: Look up contact, check tags for access
  - `contactHasTag()`: Verify membership status via tags (e.g., `avi-active`)
  - Calendar & booking operations (fetch slots, create events)
  - Coupons (`src/lib/ghl/coupons.ts`) — how member credit is spent. Credit is
    converted into a fixed-amount, single-use GHL coupon and the member enters
    the code at the venue's checkout (`courses.payment_url`), so paying by
    credit and paying cash finish in the same place. Note these endpoints are on
    API version `v3`, not the `2021-07-28` everything else uses.
- Used in auth flow to gate access and in webhook handlers
- **Webhook** (`/api/webhooks/ghl`): Receives updates from GHL, requires secret verification

**GHL decides more than membership.** Who can sign in and as what (contact tags), what tee times
exist and how many seats each has (each venue's GHL calendar, read through free slots, cached 30
minutes; the app has no tee-time table), and whether a round is confirmed and paid (the booking
pipeline, whose workflows call `POST /api/webhooks/ghl/bookings` — the only way the app learns a
round was paid). Before changing anything in those areas, read `docs/HANDOVER.md` §3.1: it lists
what GHL owns, what the app writes back, what must be set up by hand in GHL, and the GHL settings
that do nothing (`GHL_WORKFLOW_*` env vars, `GHL_AVI_PLAY_CANCELLED_STAGE_ID`).

### Email Notifications

Resend, as the second channel beside push. One notification is defined once —
`NotificationTemplates` in `src/lib/push.ts` — and `src/lib/notify.ts` fans it
out to both: `notifyMember()`, `notifyMembers()`, `notifyAdmins()`.

- **Every template has an email counterpart** (except `eventsPosted`, push only on purpose), so `notify*` is the default way
  to send one. `notifyCourse()` / `notifyFocusMembers()` cover the broadcast
  audiences. Booking reminders use it too since 2026-11-27 (push + our email,
  no text); before that GHL emailed and texted them. GHL's own calendar
  "Reminder" email (10 minutes before) is switched off on every calendar, and
  `createGHLCalendar` switches it off on new ones
  (`src/lib/ghl/calendar-notifications.ts`).
- **Booking confirmations are the app's, email only** (2026-11-27). GHL used
  to send them from the calendar appointment, and its templates arrived with
  the venue, date and tee time blank. `POST /api/bookings/create` now emails
  the booker `bookingConfirmed` (venue, date, tee time, players, address,
  how it's paid) and every admin `bookingCreatedForAdmins`, through
  `sendEmailToMember` / `sendEmailToAdmins` rather than `notify*` — the member
  is on the confirmation screen as it sends, and admins never had a push per
  booking. `createBooking` sends GHL `toNotify: false` so GHL's copy stops. A
  round an admin books for a member still sends that member
  `bookingMadeForYou` instead.
- **Nothing is throttled, and one thing is suppressed.** If a notification was
  worth pushing, every reachable recipient gets the email, however many that is:
  no cooldown, no daily cap, no send log. Membership status isn't consulted
  either — a suspended or lapsed member still hears from us. The one exception is
  `email_suppressions` (`src/lib/email/suppression.ts`): an address that hard-
  bounced, was reported as spam, or used the unsubscribe link is dropped before a
  message is built, because continuing to mail any of the three is what ruins a
  sending domain for everyone else. Reads fail open — an unreadable table sends
  to everybody rather than to nobody.
- **Deliverability.** Every message carries `List-Unsubscribe` and
  `List-Unsubscribe-Post` (RFC 8058 one-click), which Gmail and Yahoo have
  required of bulk senders since Feb 2024. The link is
  `/api/email/unsubscribe?t=<token>`, public, and the token carries the address
  signed with `EMAIL_UNSUBSCRIBE_SECRET` (falling back to the service-role key) —
  so it works from an inbox with no session and can't be edited into somebody
  else's address. It never expires: a year-old email's link must still work.
  `POST /api/webhooks/resend` is how we learn about bounces and complaints
  (Svix signature verification in `src/lib/email/webhook.ts`, implemented
  directly rather than by adding the package; `RESEND_WEBHOOK_SECRET` unset
  rejects everything). Only a **permanent** bounce suppresses — a full mailbox is
  not a dead address. A group send goes as one message per recipient through
  Resend's batch endpoint (`sendEmailBatch`, 100 per call), not bcc: only an
  individually addressed message can carry that person's own unsubscribe header,
  and a bad address then fails its own message instead of the whole send.
  `POST /api/admin/email-test` reports suppression as its own stage — it's the
  newest reason a notification silently doesn't arrive.
- **One template for every email** (`src/lib/email/template.ts`) — logo, white
  card on a tinted page, heading, body, one photo, one button that opens the app
  at the notification's own `url`. Table-based and inline-styled because email
  clients are not browsers; pure and therefore tested. `imageUrls` is the whole
  set the notification carries and `mediaBlock` shows **one** of them with a
  `+n more photos` strip along the bottom of it: four photos made the message a
  scroll, and three of them were downloads the reader paid for to reach a button
  below them all. The photo and the strip both open the post, where the rest
  are. The strip is a table row under the image rather than a badge over it,
  because an overlay needs absolute positioning and Outlook renders through Word.
  `announcementImages` (`src/lib/announcements/media.ts`) picks the set off the
  row — stills only, since no mail client will play the video, and absolute URLs
  only, since the client fetches them itself. `PushPayload.image` stays the
  single one push has room for; `PushPayload.images` is the whole set, and how
  many of them belong in an inbox is the template's decision, not the caller's.
- The push payload's `url` is relative (the service worker resolves it); the
  email prefixes `NEXT_PUBLIC_APP_URL`. Two template fields exist only for the
  email and are ignored by push: `cta`, the button's wording, and `subject`,
  the line it arrives under — separate from `title` because a push title is
  read beside the app's name ("New reservation") while a subject stands alone
  in an inbox ("Dana reserved a spot at your Aviara event").
- **"Add to your calendar"** (2026-12-12): `PushPayload.calendar` (email only) puts a
  line of links under the button — Google, Outlook, Office 365, Apple. Set on
  `bookingConfirmed`, `bookingMadeForYou`, `eventJoined`, `eventRequestConfirmed`
  and the reminders. Rules in `src/lib/email/calendar.ts` (pure, tested in
  `calendar-links.test.ts`): `roundCalendarEntry` (venue-local tee time → UTC),
  the links, the .ics, and a signed token; Apple's link is
  `GET /api/email/calendar?t=` (public, reads nothing), which serves the .ics.
  The uid is `booking-<id>` / `event-<id>`, so the confirmation and the
  reminders name the same entry.
- **No key, no channel.** With `RESEND_API_KEY` unset nothing is sent and
  nothing fails. Neither channel can fail its caller — `notify*` never throws
  and every call site `void`s it.

### Email Concierge (2026-11-29)

Members who would rather not use the app email **info@linkup.golf** with a
question and get an answer by email. Code in `src/lib/concierge/`; the why is
in `docs/decisions.md`; the outside setup is in `docs/concierge-setup.md`.

- **Path**: Google Workspace keeps the email in the info@ inbox and a routing
  rule delivers a copy to Resend's receiving address → Resend posts
  `email.received` to `POST /api/webhooks/resend` (same Svix check) →
  `handleReceivedEmail` (`handle.ts`) → `getReceivedEmail` fetches the body and
  headers → reply sent from `CONCIERGE_FROM`, threaded (`In-Reply-To`), staff
  in bcc.
- **Who is answered** (`inbound.ts`, pure): members only, matched on the From
  address; the answer goes only to that address, never a Reply-To. Never
  answered: our own sending addresses, mailer-daemons/no-reply senders,
  `Auto-Submitted`, bulk/list mail, mail without `X-LinkUp-Concierge` when
  `CONCIERGE_ROUTING_SECRET` is set, more than `DAILY_REPLY_LIMIT` (15) a day.
- **What it knows**: the calendar from today for 120 days
  (`calendar.ts` loads, `digest.ts` writes it as lines — pure, tested) and the
  sender's own rounds, plus the multi-foursome group days (Greg: 2+ foursomes
  at one venue on one day, separate tee times included — `multiFoursomeDayLines`).
  One Claude call (`answer.ts`, `claude-opus-5-5`,
  structured output, server-side refusal fallback); no tools.
- **What it decides** (`prompt.ts`): `answer`; `handoff` (anything to be done
  — join, cancel, guests — or not on the calendar: the member is told the team
  will take care of it, staff are emailed the note); `no_reply` (a thank-you).
  It never changes anything.
- **Record**: `concierge_messages` (`20261129000002`, RLS on, no policies) —
  unique on Resend's email id, written before anything is sent, so a retried
  webhook can't answer twice; holds the question, the reply and the status.
- **No key, no concierge**: `ANTHROPIC_API_KEY` unset records the email as
  failed and sends nothing.

### Host Notes (2026-12-31)

What hosts learn about the people they play with, for the owner alone. Rules in
`src/lib/host-notes/rules.ts` (pure, tested in `host-notes.test.ts`); the why is
in `docs/decisions.md`; migration `20261231000001`.

- **Email**: `/api/cron/host-notes` (every 15 minutes, public in middleware,
  checks `CRON_SECRET`, `?dry=1`, `?now=`), 5 hours after the venue-day's last
  tee time and by 9 PM, that day only. Each host of the day gets one email naming
  everyone else who played (`contactGroups`), sent from and replied to info@.
  Claimed in `host_note_requests`. Off production it goes to the owner, `[Test]`.
- **Reply**: arrives like any info@ mail (`handleReceivedEmail`), recognised by
  `Ref: LN-<token>` in the quoted text, else by subject + the sender's latest
  request. **Never stored in `concierge_messages`, answered, or sent to staff.**
  Saved whole in `host_note_replies`, then one Claude call says which words are
  about whom; `parseSorted` refuses any passage that isn't the host's own words.
  Failed sorts are retried by the cron, 5 times. Unplaced words and reported
  no-shows are emailed to the owner (without the notes themselves).
- **Introductions are kept apart** (Greg, 2026-12-31): who the host says a player
  should meet goes to `member_introductions` (`20261231000002`), with `who`, a
  `kind` (`introduction`, `host_lead`, `member_lead`) and a status (open, done,
  dropped), listed to follow up on Admin → Member Notes. A lead from another host
  is emailed to the owner. The host's first reply gets one thank-you
  (`thankYouEmail`) listing the introductions, theirs to make or not; it carries
  the reference, so a reply adds more, and words already kept are dropped (`kept`).
- **Who reads it**: `withOwnerAuth` (`src/lib/auth/with-owner.ts`,
  `OWNER_EMAIL`), not `withAdminAuth`: other admins get 404, and can't generate a
  login link for the owner. Shown on **Admin → Member Notes** and on a member's
  profile (`MemberNotesSection`). Dated notes in `member_notes`, one per person
  per reply. Not sent to GHL.

**Paused (2026-12-31):** the host email here and the hourly new-member notice go to
nobody but Greg while `HOST_EMAILS_HELD` is true (`src/lib/hosts/email-hold.ts`),
until he says the host tags are cleaned up.

### Players' introductions email (2026-12-31)

The evening of a round, from the same cron as the host email, every player but
the hosts is asked who the people they met should be introduced to. **Greg's rule:
introductions only; never ask members for information on each other.** Rules in
`src/lib/player-introductions/rules.ts` (pure, tested in
`player-introductions.test.ts`), reads/writes in `store.ts`, migration
`20261231000003` (RLS on, no policies; **no screen reads these tables**).

- Names only people that member hasn't been asked about before
  (`peopleToAskAbout`); nobody new, no email. A member with
  `contact_list_excluded` is neither named nor asked.
- Replies come through info@ (`Ref: LI-<token>`), aren't recorded or answered by
  the concierge, and only the introductions are kept: the reply's text is cleared
  once read. A question for LinkUp in it is pointed out to the owner by email.
- **Opting out** (`player_intro_opt_outs`, `20261231000004`): **Stop these
  introduction emails** in the footer, and a mail app's own unsubscribe button, open
  `/api/email/introductions?t=<token>`, which stops this email and its reminder only;
  its page can turn them back on. An opted-out member is still named in others'.
- **One reminder**, a week after they first name some, 9 AM to 8 PM; then the
  introductions are deleted. No reply, no reminder.
- Neither this nor the host email is sent about a round before `FIRST_ROUND`
  (2027-01-04, `src/lib/host-notes/rules.ts`).

### Cancellation Policy (Stripe invoices)

A seat given up late costs a share of its own price: **free** up to 2 days
before the round, **50%** the day before, **100%** on the day. "Day" is the
venue's calendar day (`todayAtVenue`, `daysUntil`), not a 24-hour count. The
tiers are `CANCELLATION_TIERS` in `src/lib/cancellation/policy.ts` — percentages
applied to each seat's own price (`bookingAmountDue`, i.e. `amount_charged`
falling back to `cost_per_player`; a hosted round's `memberPrice`), so a new
event at a new price needs no configuration. That module is pure and is the one
rule: the confirm screen, the invitation screen, the cancel dialog and the
cancel routes all read it.

- **No card is asked for.** (The card-on-file version — SetupIntent at booking,
  off-session charge on cancel, 409 `card_required` — was removed on
  2026-11-12 at the client's request.) A late cancel is **invoiced**:
  `invoiceCancellationFee` (`src/lib/cancellation/fees.ts`) issues a Stripe
  invoice (`collection_method: 'send_invoice'`, due in `INVOICE_DAYS_UNTIL_DUE`
  = 7 days, one line from `feeInvoiceLine`), finalizes it, and stores
  `stripe_invoice_id` / `invoice_url` (Stripe's hosted page: pay by card,
  download the PDF) / `invoice_pdf` / `invoice_number` on the fee
  (`20261112000001`). The member is told with `cancellationFeeInvoice` (push +
  our email, linking the hosted page). **We don't call `sendInvoice`**: one
  email, in our template, and it arrives in test mode too, where Stripe mails
  nobody. The Stripe customer is `member_payment_methods.stripe_customer_id`
  (`src/lib/stripe/customers.ts`); that table's card columns are no longer
  written.
- **Who pays: whoever cancels** — the booker for a seat they drop, an invitee for
  their own. They're the one shown the fee before confirming.
- **What's exempt** (`seatCancellationQuote`): seats booked before
  `20261103000001` (`cancellation_policy_applies` false — added false, then
  defaulted true, so the RPCs set it without knowing), seats not in
  `FEE_BEARING_STATUSES` (an unconfirmed request, a cancelled/waitlisted row),
  and an unanswered invitation (the invite-expiry cron frees those for nothing).
  Only member-initiated cancels charge; admin deletes, the expiry cron, host
  takedowns and invitation declines never do.
- **Order**: the fee row is written *before* the seat is released, so a failed
  write refuses the cancel instead of letting it through free (unique per
  `booking_id` / registration: a double tap records one fee). A cancel that then
  fails discards it. Then the invoice, idempotency-keyed on the fee; the invoice
  id is written as soon as it exists so a retry picks the same one up. If Stripe
  can't be reached the fee is still `unpaid` and the member still told; **Pay
  invoice** on `/more/payments` (`POST /api/cancellation-fees/[id]/invoice`,
  `feeInvoiceUrl`) issues it then. Invoicing never fails the cancel.
- **Statuses**: `pending` (recorded, not invoiced yet), `unpaid` (invoiced or
  due one), `paid`, `waived`.
- **Webhook** `POST /api/webhooks/stripe` (signature-verified,
  `STRIPE_WEBHOOK_SECRET`): `invoice.paid` → `settleFeePaid` (marks it paid and
  sends the member `cancellationFeePaid`, a receipt, only on the delivery that
  moved it); `invoice.voided` → `settleFeeWaived` — **voiding the invoice in the
  Stripe dashboard is how an admin waives a fee** until there's an admin screen.
  `checkout.session.completed` / `payment_intent.succeeded` still settle fees
  from the card era.
- **No key, no policy.** `stripeEnabled()` (`src/lib/stripe/config.ts`) needs
  only `STRIPE_SECRET_KEY` — nothing runs Stripe in the browser any more
  (`@stripe/stripe-js` and `@stripe/react-stripe-js` were uninstalled). The
  `(app)` layout reads it on the server and hands it down through
  `CancellationPolicyProvider`; `useCancellationPolicyOn()` is what the confirm
  screen, the cancel dialog and `/more/payments` ask.
- Nothing blocks a member with an unpaid fee from booking again; the invoice
  and its due date are the whole of the collection.

### Membership card (Update card, 2026-12-23)

GHL sells the membership, Stripe charges it. **More → Payments** shows the
member's own subscription (found by `metadata.contactId`, then by email) and
**Update card**. Rules in `src/lib/billing/rules.ts` (pure), Stripe in
`card.ts`, the emailed link in `link.ts`; tested in `update-card.test.ts`.

- The card is entered on Stripe's page (Checkout, setup mode), which states what
  will be charged. `finishCardUpdate` then puts it on the subscription, makes it
  the customer's default and pays the missed invoices named on the session, only
  while the subscription is failing. It runs from the page the member returns to
  (`/update-card?session_id=`) and from the webhook, and applies once
  (`linkup_card_result` on the session).
- **Webhook**: `invoice.payment_failed` pushes and emails the member a signed
  30-day link (`/update-card?t=`), once per invoice (`linkup_card_email_sent` on
  the invoice). `/update-card` and `/api/update-card` are public, because a
  failed payment can take the membership tag off.
- A subscription Stripe has already ended can't be revived: **Join again**.
- **Locked out by a failed payment** (2026-12-29): a former member with no round
  ahead is still emailed a sign-in code (`checkSignInAccess` → `lapsed`), and
  is never signed in. Once the code proves the address, `lapsedMemberPath`
  (`lapsed.ts`) sends them to `/update-card` if Stripe says a payment failed,
  else `/membership-required?reason=ended` (Join again) or `?reason=contact`.
  Never say how a payment stands before the code. `/api/auth/callback` and
  `/auth/confirm` do the same.
- **Paying brings access back**: `restoreMembership` (`restore.ts`) puts the
  community's `membership_tag` back in GHL, only on a former member and only
  after an invoice that had failed (`wasMissed`), from `finishCardUpdate` and
  from `invoice.paid`. An ordinary renewal never does, and a suspended member
  never gets it. Tested in `lapsed-member.test.ts`.
- Uses `STRIPE_SECRET_KEY`, which has to be the live key of the account GHL
  charges through, and able to write Subscriptions, Customers, Invoices and
  Checkout Sessions.

### Push Notifications

- **Hook**: `usePushNotifications()` in `src/hooks/usePushNotifications.ts`
  - Handles browser permission request
  - Manages subscription via Service Worker
  - Stores endpoint/keys on server
- **VAPID keys**: Set in env (generate via `npm run generate-vapid`)
- **Service worker**: Next-PWA manages offline support; custom manifest at `/public/manifest.json`
- **Caching strategy**: API calls cached 24h, images cached 30d

### Validation & Input Handling

**Lightweight validators** in `src/lib/validation.ts` (no external deps):
- Email validation
- String length/format
- Date (YYYY-MM-DD)
- UUID
- Composite validators for bookings, referrals, messages
- `sanitiseText()`: HTML escape for safety

**Pattern**: Validate on route handler, return `{ valid: boolean, errors: string[] }`; return generic error messages to clients for security (e.g., "If that email is registered...").

### Rate Limiting

`src/lib/rateLimit.ts`: In-memory rate limiter by IP address. Used on auth endpoint (5 attempts per 15 minutes). Implement per route handler that needs it.

### Usage Tracking (member activity)

`member_activity_events` records who visits and acts in each area of the member
app, behind `/admin/analytics`. The registry in `src/lib/activity/areas.ts` is
the single source of truth — every action name, the area it belongs to, whether
it counts as a **view** (landed on an area) or an **action** (opened a specific
item, or changed state), and whether a client may emit it.

- **Client views**: `ActivityTracker` (mounted in `src/app/(app)/layout.tsx`)
  maps each pathname through `activityForPath()` and POSTs to `/api/activity`.
  `trackActivity()` (`src/lib/activity/track.ts`) is also called directly for
  in-page actions (an offer's CTA). Repeats collapse over a 5-minute window.
- **Server actions**: `logActivity()` (`src/lib/activity/log.ts`) is called from
  the route that performs the transaction — booking create/cancel, hosted-event
  registration, first DM to a member. Always `void`-ed: analytics must never
  fail or slow the request that produced it.
- The ingest route derives area and kind from the action name, and rejects
  actions flagged server-only — a member can't POST themselves a booking.
- The report reads three admin-only `SECURITY DEFINER` RPCs
  (`member_activity_rollup`, `activity_area_breakdown`, `activity_daily_totals`);
  the rollup left-joins from `members`, so members with no activity — the "who
  hasn't used the app" half — are in the result rather than missing from it.
- Admin routes are in their own route group and are never tracked; admins are
  excluded from the report by default.

**Community calendar attempts** (2026-12-15): `/calendar` is its own view
(`event_calendar_viewed`), apart from `/book`, which redirects there. Every
join, claim and cancel (`POST /api/calendar/[id]/{join,claim,cancel}`) writes
one row however it ends — `event_joined`, `event_slot_claimed`,
`event_cancelled`, or `event_action_refused` with the reason the member was
shown in `target_label` (`recordEventAttempt`, `src/lib/events/attempt-log.ts`;
rules in `src/lib/events/attempts.ts`, pure, tested in `event-attempts.test.ts`).
`withAuth` records the refusals it makes for those routes (GHL unreachable,
membership not active, guest or former member). The activity feed shows
refusals in red. Look a member up on Admin → Analytics to see what they tried.

Sign-ins (`signed_in`, area `session`) are recorded by both auth callbacks
alongside the existing `members.last_sign_in` stamp.

`20260901000001_seed_member_activity.sql` backfills from records the app
already had — `members.last_sign_in`, `bookings`, `hosted_event_registrations`,
and direct `conversations` — so the report isn't blank on day one. It seeds
**only** activity the live tracker also records, so no source dries up after
the backfill, and every seeded row carries `metadata.backfilled = true`. The
report's "live tracking since" date deliberately ignores those rows.

Adding a new tracked area means adding an entry to `ACTIVITY_ACTIONS` (and a
path case if it's a page view) — no migration, since `area` is free text
validated at the API boundary.

Charts use **Recharts** (`src/components/admin/ActivityCharts.tsx`) — the only
charting dependency in the project. Events and people are plotted as two
synced small multiples rather than one dual-axis chart, and the colours are
brand steps validated for colour-vision deficiency and surface contrast; the
file documents which is which.

### Curated Introductions (playing partner matching)

Admin-led, no AI, nothing automatic — `docs/playing-partner-matching.md` is the
full write-up. Members call it **Curated Introductions**; the code still says
"match". An admin opens **Admin → Curated Introductions**, the app lists the players who
fit a member, and the admin chooses who to recommend, with a note.

- **Optional, switched on from More** (`/more/match-profile`, "Curated
  Introductions"). **Since Phase 3 piece 2 (2026-12-03) the screen asks six
  written answers instead of the checkboxes below** (see the Phase 3 bullet);
  the checkbox answers stay stored and the matching reads them until piece 3.
  What follows describes the checkbox survey: one switch, **Turn on Curated Introductions**, and the
  survey under it while it's on, in two steps (`MatchSurveyForm`: **Describe
  Yourself**, then **Describe Your Ideal Match**, with step indicators, Back /
  Continue, and Submit on the last; one answers state, so nothing is lost
  between steps; Continue / Submit flag the step's missing required answers).
  Submitting is what turns it on the first time (`PUT /api/match-survey`),
  and GET pre-fills from the profile (industry, role from `roleFromTitle`,
  skill from the handicap); after that the switch is
  `PATCH /api/match-survey { enabled }`, which keeps the answers.
  `open_to_suggestions` now means "on", **both ways**: off takes a member out of
  other people's candidate lists, out of the admin queue, and
  `GET /api/recommendations` returns nothing for them. No row reads as off. The
  mandatory gate (`MatchSurveyGate`) was removed on 2026-11-12.
  `eligibleForIntroductions` (home course, active, membership tag) decides who
  is offered it. Questions and validation are one module,
  `src/lib/matching/survey.ts`; what they offer and seek is saved back onto
  `member_profiles`.
- **Wording is the client's** (2026-11-12, revised 2026-11-20): step 1
  "Describe Yourself" (Your business, Your golf, About you), step 2 "Describe
  Your Ideal Match" (What you're looking for, Who you'd like to meet, Who
  you'd like to play with). Objectives have no limit (`MAX_GOALS` is gone).
  Golf skill reads "I'm an excellent / a good / a new golfer"; the skill
  preference "Excellent / Good / New golfers" (Good still lets in excellent,
  `SKILL_FITS`). Play times are `weekday_afternoon` / `weekend_afternoon`
  only; the retired values are read as the afternoon of the same kind of day
  by `normalisePlayTimes`, in `toMatchProfile` and `validateSurvey`, so stored
  rows weren't rewritten. Both industry questions offer **Other** with a name
  (60 chars): stored as itself beside the listed labels (`industry`,
  `meet_industries` are text), held apart in the app shape as
  `industry_other` / `meet_industry_other` (`toMatchRow` writes,
  `toMatchProfile` reads), and matched by `sameIndustry` (same words, or a
  shared non-generic word). No migration. Objectives relabel old values:
  `hiring` = "Team Members", `get_mentorship` = "Mentors" (looking for one),
  `give_mentorship` = "Mentees" — mapped by meaning, so old answers keep theirs.
  The survey's industries (`SURVEY_INDUSTRIES`) drop "Business Owner / Founder"
  (a role — `ROLES`, "Founder / Owner / CEO") and replace "Other" with
  "Non-profit"; the app-wide `INDUSTRY_CATEGORIES` is unchanged.
  `20261112000002` moved founder picks to `meet_roles` / `role`.
- **"Who you'd like to meet" ranks, "who you'd like to play with" filters.**
  Preferred industries (incl. a named one) and roles (blank = any) and
  preferred company size (`any`, or `SIZE_BUCKET` maps Solopreneurs and 2–10
  to "1-10") are the `audience` weight. Gender, skill,
  attitude and the five habits are filters, checked both ways (`mutualFit`),
  and an unanswered counterpart question fails the filter. Gender is optional
  (no "Prefer not to say"), so a blank gender fits only "No preference". Skill
  is self-described (`skill`); a member who answered before it existed is read
  from their handicap (`skillOf`). `pairScore` is the geometric mean of both
  directions (`MATCH_WEIGHTS`). The admin can't override a preference:
  `POST /api/admin/matching/[memberId]` rebuilds the list and refuses any pick
  not on it, and refuses a member who has it off.
- **`member_match_profiles` has RLS on and no policies.** Gender, the smoke /
  music / booze answers and the preferences are read only through the service
  role, and shown only on the admin screen — never on a profile, never in a
  note or chip (`rules.ts` builds those from the business and golf answers
  alone, and a test pins it).
- **An introduction is two-sided** (2026-11-24, Phase 1 of the open-ended
  redesign in `docs/proposals/curated-introductions-open-ended.html`): the send
  writes a `play_suggestions` row for the member **and** one for each
  recommended player, and both get the same `curatedIntroduction` push + email
  ("You have a new match in your Curated Introductions" — no name, no reason).
  Members may only read their own rows (`20261104000002`). The admin's `note`
  is optional and internal: `GET /api/recommendations` never returns it, nor
  `sharedChips`. Not now sets `dismissed` on the member's own row and keeps the
  pair off the admin's list for `DISMISS_COOLDOWN_DAYS` (90) — a Not now from
  either side hides the pair. A pair sent either way stays listed but locked
  (`recommendedAt` / `suggestedAt`), and the send route refuses it.
- Member-side, everything reads one store, `useRecommendations()`: the queue
  at the top of More → Curated Introductions (`RecommendedPartners variant="queue"`,
  where the notification opens; on a computer it's in the sidebar, which lists
  every More item), the same cards on Members and Home, the member list's
  `SuggestedTag` (a plain "Introduced" label), and the Suggested tab in both
  Add player flows on /book (`PlayerKind` "suggested" is a member everywhere
  downstream). None of them shows a reason; members judge from the profile.
- The admin lists page by `MATCHING_PAGE_SIZE` (20): `?offset=&limit=` on
  both `/api/admin/matching` routes. The candidate list is scored whole and
  sliced, because ranking needs everyone.
- `members_played_with` (20260911000001) is the one "who has played with whom":
  the candidate list excludes everyone in it, and the member profile's
  `hasPlayedWith` badge now reads it (it read `play_history`, which nothing
  writes).
- **Phase 3 (2026-12-03, in progress; `docs/curated-introductions/phase-3-plan.md`)**:
  six written answers, read by Claude into a private profile. Piece 1 is built
  and nothing uses it yet: `src/lib/matching/reading/` — `rules.ts` (pure,
  tested in `match-reading.test.ts`: the six prompts, validation, hashing, the
  prompt and JSON schema, checking the AI's answer, filing labels under
  categories), `ask.ts` (one `claude-opus-5-5` call, structured output,
  server-side refusal fallback), `store.ts` (`saveAnswers`, `readMember`,
  `mergeCategory`). Tables `member_match_readings` and `match_categories`
  (`20261203000001`, RLS on, no policies). A member is read only when their
  answers changed (`answers_hash` vs `read_hash`); a failed reading is kept as
  `failed` and retried on the next save, and never fails the member. Industries
  and roles grow: a label the AI names that isn't listed is added (at most 3
  per reading); an admin merges near-duplicates (`merged_into`, followed by
  `canonicalId`). Gender and age **requests** are recognised by the AI and
  applied by rules against private gender / date of birth (piece 3); the AI
  never weighs them. Answers reach Claude without name, email or phone.
  **Piece 2 (the member screens)**: `/more/match-profile` shows
  `WrittenAnswersForm` (five answers in the same two steps — step 2 was cut
  from three to two on 2026-12-03, `want_person` retired; required are
  business and golf, both ways — `REQUIRED_ANSWERS`; "You, as a person" is
  optional) started from the profile's three summaries (`startingAnswers`
  in `reading/summary.ts`). `PUT /api/match-survey { answers }` saves and turns
  it on (writing only `open_to_suggestions` / `completed_at`, so old checkbox
  answers in the row stay); the page then calls `POST
  /api/match-survey/reading` (`maxDuration` 150), which reads and returns
  **Here's what we understood** (`readingSummary`: plain sentences; never the
  sensitive mentions). Opening the page with a reading pending or failed asks
  again. `MatchSurveyForm` and the checkbox `PUT` are gone. **Piece 3 (the
  matching)**: `reading/fit.ts` (pure, tested in `match-fit.test.ts`) turns a
  member's current reading (`read_hash = answers_hash`) — or, failing that,
  their old ticked answers — into one `MatchFacts` shape; `mutualRequests`
  filters both ways (gender and age against the private fields, `rules_out`
  against habits / pace / rules / attitude, the old skill and attitude
  preferences) and `pairFit` scores. `buildCandidateList` uses it whenever
  either member has a current reading, and the old `mutualFit` / `pairScore`
  otherwise. Something a request needs that the other member hasn't said
  doesn't rule them out: it comes back as `unchecked` (with `flags` for
  wording the AI couldn't place) and the admin list shows it as a "Check:"
  line. **Piece 4 (the admin screen)**: each candidate has **Compare their
  words** (`PairCompare`, `GET /api/admin/matching/[memberId]/pair/[otherId]`):
  both members' answers side by side, or their profile summaries where
  they've written none (marked). **Ask AI** (`POST` on the same route,
  `reading/pair.ts` pure + `pair-store.ts`) asks Claude for introduce / maybe /
  skip, business, golf, clashes and a note; sent without names, gender, age,
  gender/age requests or sensitive mentions, and told never to weigh protected
  traits. Kept in `match_pair_views` (`20261203000002`, RLS on, no policies,
  one row per pair in id order) against both members' answers hash, and marked
  out of date when either changes. **Admin → Curated Introductions →
  Industries & roles** (`/admin/matching/categories`,
  `/api/admin/matching/categories`) lists both lists with member counts, new
  ones first, **Merge** and **Undo**. **Release pieces 2–4 together**
  (migrations `20261203000001` and `20261203000002` first).

### Partner trials (BabesGolf, 2026-12-07)

A partner league's members get a free month. Rules in `src/lib/partners/trial.ts`
(pure, tested in `partner-trial.test.ts`); the why is in `docs/decisions.md`.

- **Sign-up**: `/join/<partner>` (public) → `POST /api/join/[partner]` (public,
  10 tries / 15 min per IP) → `signUpForTrial` (`src/lib/partners/signup.ts`):
  the code (`partner_trial_codes`, open `issued_on`..`valid_until`, 30 days, any
  number of uses), refuses a GHL contact that's already a member, writes the
  `partner_trials` row (unique by email and by phone: **one per person, ever**),
  then the GHL contact gets `trial-babesgolf` (access) and `source-babesgolf`
  (kept for good); GHL failing deletes the row. Emails `partnerTrialWelcome`.
  No payment details, no member row until she signs in (found by `ghl_contact_id`).
- **The tag** (`PARTNER_TRIAL_TAGS` in `src/lib/ghl/tags.ts`) is in
  `COURSE_TAG_MAP` (Aviara, San Diego) but not `MEMBERSHIP_TAGS`: full access
  (`isGuestOnly` false), no membership workflow, no referral commission. Listed
  in the directory with the partner's label (`trialLabel`), and offered Curated
  Introductions.
- **Joining events**: only dated before `expires_on` (`trialAllowsDate`,
  `trialExpiryFor` in `src/lib/partners/store.ts`, in `/api/calendar/[id]/join|claim`,
  409 `after_trial`).
- **Cron** `/api/cron/partner-trials` (daily 16:00 UTC, public in middleware,
  checks `CRON_SECRET`, `?dry=1`, `?now=`): `partnerTrialEnding` 5 days before;
  on `expires_on` the tag comes off (she's a guest), `ended`, `partnerTrialEnded`;
  a membership tag at any point marks it `converted`, nothing sent.
- **Admin → Partner Trials** (`/admin/partners`, `GET`/`POST /api/admin/partners`,
  `DELETE /api/admin/partners/codes/[id]`): codes, sign-ups, **Download CSV**
  (`trialReportCsv`: name, email, phone, signed up, code, events joined), which
  Greg sends the partner. Migration `20261207000001`.

### Host assessments (2026-12-20)

Keeping a host is Greg's judgement, one click at a time; nothing ends a host
automatically. Rules in `src/lib/hosts/assessment.ts` (pure, tested in
`host-assessment.test.ts`), the work in `assessment-store.ts` (tested);
migration `20261220000003` (`host_assessments`, RLS on, no policies, and
`hosts.assessment_notified_at`). The why is in `docs/decisions.md`.

- **Who**: every active, non-admin host with no event dated more than 30 days
  ahead, on **Admin → Hosts → Assessments** (`HostAssessments`,
  `GET`/`POST /api/admin/hosts/assessments`; the Hosts menu badge counts them).
- **Continue**: asked again in 30 days. **Revoke**: the host tags come off in
  GHL (which suspends the host), the app syncs, `hostStatusRevoked` is emailed.
  A GHL failure puts everything back. Someone whose membership came only from
  hosting gets `host-grace-<community>` (`HOST_GRACE_TAGS`) for 14 days: member
  access, not a host, not in `MEMBERSHIP_TAGS`, and no joining events dated
  after it (409 `after_host_access`); then a guest.
- **Revoke is refused outside the live app** (`isProductionApp`): staging shares
  the same GHL account.
- **Cron** `/api/cron/host-assessments` (daily 16:00 UTC, public in middleware,
  checks `CRON_SECRET`, `?dry=1`, `?now=`): tells admins of hosts newly due, once
  each (`hostsToAssessForAdmins`), and takes grace tags off.
- **Stripe is not touched yet.** Greg wants a host's subscription paused while
  they host and resumed on revoke. Until that's tested on one real subscription,
  a revoked host with a membership of their own shows a "resume in Stripe"
  reminder until **Done** (`billing_resumed_at`).

### External Outreach (2026-12-12)

A paid prospecting service beside Curated Introductions: More → **External
Outreach** (`/more/external-outreach`, listed right under Curated
Introductions, and linked from the bottom of that page). Greg's wording for the
offer is on the page as he wrote it. Rules in `src/lib/outreach/rules.ts`
(pure, tested in `external-outreach.test.ts`); reads/writes in `store.ts`;
migrations `20261212000001` (`external_outreach_requests`, `external_outreach_periods`,
RLS on, no policies) and `20261212000002` (typed answers).

- **The form** (the ICP): industry, role, company size (headcount) and company
  size (revenue) are **typed text fields**, not choices (Greg, 2026-12-12,
  `20261212000002`); years of experience is a short list of chips. The optional
  outreach message shows Greg's message as its placeholder
  (`DEFAULT_OUTREACH_MESSAGE`), and a blank one means that message is sent (the
  CSV says "Default message"). Start needs at least one answer (`icpIsEmpty`).
- **Discuss** logs the form (`action = 'discuss'`), tells admins, and opens
  Greg's 1:1 scheduler (`ONE_ON_ONE_CALL_URL`, the Let's Talk button on
  linkup.golf/join). **Start** logs it, writes a period, and issues a **$500
  Stripe invoice due in 7 days** the way late-cancellation fees are invoiced
  (`send_invoice`, finalized by us, our email `externalOutreachInvoice`, no
  `sendInvoice`); admins get `externalOutreachForAdmins`. Stripe failing keeps
  the period `pending` and tells admins to invoice by hand.
- **30 days after a start or renewal** `/api/cron/external-outreach-renewals`
  (daily 17:00 UTC, public in middleware, checks `CRON_SECRET`, `?dry=1`,
  `?now=`) sends `externalOutreachRenewal` once (claimed on
  `renewal_email_sent_at`). The page then offers **End the service**, **Renew
  as is** (last ICP, new invoice) and **Renew with edits** (form, then a new
  invoice). Each member's newest period decides (`outreachStage`). Ending is
  allowed any time.
- **Webhook**: `invoice.paid` / `invoice.voided` with `linkup_outreach_period_id`
  in the metadata mark the period paid (receipt `externalOutreachPaid`) or void.
- **Admin → Curated Introductions → External Outreach**
  (`/admin/matching/outreach`, `GET /api/admin/outreach`, `?format=csv`):
  subscriptions with invoice status, and the log, **Download CSV**.
- Nothing about running the outreach itself is in the app: the team does it.

### Business dashboard (/insights, 2026-12-02)

Admins and dashboard-only viewers (`dashboard_viewers`, by email; may hold no
membership). `/insights` is outside `/admin`, in `NOT_GUEST_GATED`, and its
server layout is the gate; a viewer lands there (`workspaceLandingPath`). The
API (`/api/insights`) sends member names and classifying data to admins only.
First widget, **Community Mix**: a community's active members (those carrying
its `membership_tag`) against `community_slots` (category, target,
`watch = 'strict'`). An admin places members in slots (`member_mix_slots`, more
than one allowed) with a level and company stage (`member_mix_profiles`). Only
saved classifications count; suggestions are shown pre-ticked. Limits are on
`communities.mix_*`. Rules in `src/lib/insights/mix.ts` (pure, tested): balance
is judged on shares of the plan, strict slots say "Stop recruiting", and
decision-makers should be at least 60%. Migration `20261202000001` seeds San
Diego from Greg's targets sheet. The why is in `docs/decisions.md`.

**Revenue** (`/insights/revenue`, 2026-12-23, admins only: `withAdminAuth`):
membership money, read live from Stripe on each load. GHL sells a membership and
Stripe charges it, so only Stripe is counted. This month and the next five
(collected + expected), the five months before, the days of the month members
are charged, and who isn't paying: card failing now, lost to a failed card,
paused, member tag with no subscription (an admin marks each Free / Pays another
way / Follow up), billed at $0, hosts still charged; **Download CSV**. Rules in
`src/lib/revenue/rules.ts` (pure, tested in `membership-revenue.test.ts`);
`stripe.ts` turns Stripe's records into facts (`revenue-stripe.test.ts`),
`load.ts` adds the members. A paused subscription still reads "active" in
Stripe: check `paused`. GHL adds a coupon only when an invoice is made, so no
forecast sees one coming. Key: `STRIPE_REPORTING_KEY` (restricted, read-only),
else `STRIPE_SECRET_KEY`; a test key shows a banner. Migration
`20261223000001` (`membership_revenue_forecasts`,
`membership_billing_decisions`, RLS on, no policies); without it the figures
still load and decisions can't be saved.

### Scheduled Jobs (Vercel Cron)

Configured in `vercel.json`:
- `/api/cron/booking-reminders`: every 15 minutes — also community calendar events (everyone joined, and the host with flags `events.host_reminder_*`; `event_registrations.reminder_*`, `20261128000007`; bookings moved onto an event are skipped, and the import carries their sent flags over). Reminds every player (`playingMemberId`, so invited members too) of booked tee times **and** hosted-round reservations, by push and email (`notifyMember`; no SMS, no GHL webhook since 2026-11-27): 7 days and 3 days before, and 8 PM the night before (venue time). Nothing on the morning of the round — the client judged the night before enough. The night-before reminder replaced a 6-hours-before one; `bookings.reminder_6h_sent` is no longer read. One wording for all, the client's. Rules and copy in `src/lib/bookings/reminders.ts` (tested); a reminder is sent from 8 minutes before its moment to 30 after, never later, so nothing stale goes out. Flags: `reminder_{7d,3d,evening}_sent` on `bookings` and `hosted_event_registrations` (`20261127000003`, which also clears the evening flag in `move_booking_group`)
- `/api/cron/hosted-events-complete`: daily at 08:00 UTC — moves past-dated `upcoming` hosted events to `completed`
- `/api/cron/booking-surveys`: every 15 minutes — sends the post-round satisfaction survey push once a round has finished. Guarded by `bookings.survey_prompt_sent`. The in-app prompt (`useBookingSurvey`) fires on its own timer for members with the app open; this reaches everyone else.
- `/api/cron/booking-invite-expiry`: every 15 minutes — expires an added player's invitation nobody answered by 5 hours before tee time (venue timezone): `invite_status = 'expired'`, the row cancelled to free the seat, its GHL appointment cancelled, and the booker told. Rule in `src/lib/bookings/invitations.ts` (`inviteExpiresAt`); the invitation screen refuses a late answer on its own, so the cron only decides when the seat comes back.
- `/api/cron/hosted-event-proof-reminders`: every 5 minutes — pushes and emails the host 20 minutes after their round's tee time (venue timezone) asking for the proof photo. Guarded by `hosted_events.proof_reminder_sent` (`20261008000001`); skips a round that already has a proof, and a legacy row with no clock tee time is never reminded. Timing rule in `src/lib/hosts/proof-reminder.ts`.
- `/api/cron/ghl-member-sync`: daily at 06:00 UTC — full GHL → Supabase member reconcile (`runBulkGhlSync` in `src/lib/sync/bulk.ts`). Imports contacts that gained an access tag and deactivates members whose tag was removed. It's the backstop, not the only path: a member is also re-synced on login and on a GHL `contact.updated` webhook, and the admin **Sync from GHL** button (`POST /api/admin/sync`) runs the same full reconcile on demand.

- `/api/cron/slot-release-notices`: every 15 minutes — the **slot-release notice** agreed with Aviara management (2026-11-28): 72 hours before every Aviara tee time with fewer than four players (every seat not cancelled/waitlisted counts, the playing host included) the golf shop is emailed Greg's wording, copied to Greg, replies to the copy addresses. Later sign-ups are not emailed; Greg adds them to the club's tee sheet himself. A venue setting (`courses.slot_release_notice_*`, `20261128000002`), edited on the venue's admin form ("Email the club about open slots"): club address, copy-to, hours, threshold, text with `[Host name]`, `[event date]`, `[tee time]`, `[number of confirmed players]`. Once per tee time: claimed in `slot_release_notices` before sending, released if the send fails. Host name: the host seat at that tee time, else the venue's playing host, else the first booker. **Tee times nobody has booked are notified too** (`heldTeeTimes`): the club holds them anyway, so every tee time the venue's calendar still offers (`slotsForDate`) counts as held — a full one has dropped out of the calendar, and full tee times are never notified. On a day nobody booked, the playing host counts as one player in its first tee time. More offered tee times than the day's cap can fill (`maxTeeTimesForCap`) is read as an un-narrowed GHL range: the day keeps only its booked tee times, or the first offered if none. A day the calendar offers nothing (taken off by the admin) gets nothing. `[open slots]` (slots held minus players) is in the default text and the subject. **Once the calendar is live (`calendarLive`) only calendar events are counted** — old bookings and the GHL calendar are not read, so a booking the Aviara import couldn't match never reaches the club. Before that, **on a date with community calendar events, the events are the count** (`withEventTeeTimes`: players = `takenSlots`, slots = foursomes × 4, `isShort`), and bookings moved onto an event (`bookings.event_id`) are skipped. **Only production (`NEXT_PUBLIC_APP_URL` = `https://app.linkup.golf`) writes to the club**; any other deployment sends only to the copy addresses, subject prefixed `[Test]`, and accepts `?now=<ISO>` to run as of another moment. Rules in `src/lib/venues/slot-release-notice.ts` (tested); same send window as the reminders (8 minutes early to 30 late)
- `/api/cron/credit-coupons`: daily at 07:00 UTC — reconciles open credit coupons against GHL (`syncCreditCoupons` in `src/lib/credits/coupons.ts`). Marks used codes spent, and voids ones that never reached GHL so their credit returns to the wallet. GHL doesn't notify us either way, and the in-app syncs only fire when someone opens their wallet or the admin list. Credit codes themselves don't expire (see `20260822000001_credit_coupons_no_expiry.sql`) — a member gets credit back by refunding a code, not by letting it lapse.
- `/api/cron/ai-visibility`: monthly, 15:00 UTC on the 1st (public in middleware, checks `CRON_SECRET`) — the **AI visibility benchmark** (Greg, 2026-12-02): asks Claude with web search on (`claude-opus-5-5`, `web_search_20260209`, no system prompt) the ten questions in `VISIBILITY_PROMPTS`, none naming LinkUp, and records whether LinkUp Golf was named, its place against MulliGolf and SparkGolf, whether linkup.golf was cited, the sites cited and the sentence that names us (`ai_visibility_checks`, `20261202000002`, RLS on, no policies). Emails every admin the report against last month (`buildVisibilityReport`). `?email=0` records without emailing; no `ANTHROPIC_API_KEY`, no run. Rules in `src/lib/ai-visibility/score.ts` + `report.ts` (pure, tested); the call in `ask.ts`. Other assistants (ChatGPT, Gemini, Perplexity) would be further `engine` values

- `/api/cron/event-contact-lists`: hourly (public in middleware, checks `CRON_SECRET`) — the **day-after contact list** (Greg, 2026-12-02): from 9 AM venue time the day after a community calendar round, each player is emailed "Thanks for playing yesterday!…" with the first name, last name, title, organization, LinkedIn and email of everyone who played, in the body and as a CSV attachment. One list per venue-day; the host plus everyone still `joined` (not waitlisted, cancelled or an unconfirmed late request) — the delay is so an admin can remove no-shows from the event's Players list first. Named guests appear by name only and aren't emailed. Sent individually through `sendEmail` (attachments, which the batch endpoint refuses), past the suppression list; once per venue-day, claimed on `events.contact_list_sent_at` (`20261202000003`); never later than that day. `?dry=1` reports without sending, `?now=<ISO>` runs as of another moment. Rules in `src/lib/events/contact-list.ts` (pure, tested). Every booking confirmation email (`eventJoined`, `eventLateRequest`, `eventRequestConfirmed`, `bookingConfirmed`) ends with Greg's notice that this happens and that a member can ask to be left out (`CONTACT_LIST_NOTICE`, through the email-only `PushPayload.emailNote`); an admin leaves someone out with **Exclude from contact lists** on Admin → Members (`members.contact_list_excluded`, `20261202000004`, `PATCH /api/admin/members/[id]/contact-list`): not listed, not sent it, no missing-details alert. When a member joins or makes a late request with any of the six details blank, admins get `playerContactMissingForAdmins` (push + email, naming the fields; add them in GHL); whatever is still missing the day after is a blank cell

- `/api/cron/revenue-forecast`: monthly, 16:00 UTC on the 1st (public in middleware, checks `CRON_SECRET`) — keeps the month's membership forecast in `membership_revenue_forecasts`, once, so Insights → Revenue can set what came in beside it. Skipped without a live Stripe key
- `/api/cron/monthly-schedule`: the 2nd of every month, 16:00 UTC with two retries an hour apart (public in middleware, checks `CRON_SECRET`) — the **monthly schedule email** (Greg, 2026-12-20): every active San Diego member (`holdsCommunityMembership`, so hosts too; not guests or partner trials) is emailed, in Greg's wording, the confirmed multi-foursome days at Aviara (the `tee_sheet_synced` venue) for the next 60 days: date, foursomes, start time (15 minutes before the first tee time, for introductions), seats available ("Full" when none). Two or more **confirmed** foursomes on a day count, as one event or several. Email only. Each member's table leaves out events a host keeps them out of. Once a month, claimed in `app_settings` (`monthly_schedule_email:YYYY-MM`), given back if nothing was sent; a month with nothing to list sends nothing. Anywhere but production only Greg gets it, marked `[Test]`; `?test=1` does that on production, `?dry=1` reports, `?now=<ISO>` runs as of another moment. Rules in `src/lib/events/monthly-schedule.ts` (pure, tested)

Verify request via `CRON_SECRET` env var to prevent unauthorized triggers.

`/api/cron/daily` (guest-membership expiry, Focus LinkUp notifications) and
`/api/cron/play-suggestions` (weekly play-partner suggestions) were removed —
they'd been dropped from `vercel.json`'s cron config (and were therefore no
longer running) without the route files or these docs being updated to
match. If that functionality is needed again, reintroduce it as a fresh
implementation rather than resurrecting the deleted routes as-is.

## Environment Variables

Required in `.env.local`:

```
# Supabase
NEXT_PUBLIC_SUPABASE_URL=https://...supabase.co
NEXT_PUBLIC_SUPABASE_ANON_KEY=...
SUPABASE_SERVICE_ROLE_KEY=...

# Go High Level
GHL_API_KEY=...
GHL_LOCATION_ID=...
GHL_COMPANY_ID=...   (agency id; unused since 2026-11-30, when hosts stopped getting a GHL user)
GHL_WEBHOOK_SECRET=...

# App
NEXT_PUBLIC_APP_URL=https://app.linkup.golf

# Push notifications
NEXT_PUBLIC_VAPID_PUBLIC_KEY=...
VAPID_PRIVATE_KEY=...
VAPID_CONTACT_EMAIL=hello@linkup.golf

# Email notifications (Resend) — unset means the channel is off
RESEND_API_KEY=...
EMAIL_FROM=LinkUp Golf <notifications@linkup.golf>
EMAIL_REPLY_TO=hello@linkup.golf   (optional)
RESEND_WEBHOOK_SECRET=whsec_...    (bounce/complaint webhook; unset = nothing is learned)
EMAIL_UNSUBSCRIBE_SECRET=...       (optional; falls back to the service-role key)

# Email concierge — unset key = off
ANTHROPIC_API_KEY=sk-ant-...
CONCIERGE_FROM=LinkUp Golf <info@linkup.golf>
CONCIERGE_STAFF_EMAILS=...         (comma-separated; bcc on answers, told of handoffs/failures)
CONCIERGE_ROUTING_SECRET=...       (optional; X-LinkUp-Concierge header from the Workspace rule)

# Stripe — cancellation policy (late-cancel invoices); unset = policy off
STRIPE_SECRET_KEY=sk_...
STRIPE_REPORTING_KEY=rk_live_...   (optional; read-only key for Insights → Revenue, falls back to STRIPE_SECRET_KEY)
STRIPE_WEBHOOK_SECRET=whsec_...    (invoice.paid + invoice.voided; unset = webhook rejects everything)

# Cron security
CRON_SECRET=... (32+ random chars)
```

See `.env.local.example` for template.

## Development Patterns

### Creating a New Page

1. Add file to `src/app/(app)/path/page.tsx` (protected) or `src/app/path/page.tsx` (public)
2. Use `'use client'` if you need interactivity
3. Access auth/profile via `useProfile()` / `useUser()` in client components
4. Use `createServerComponentClient()` for data fetching in Server Components
5. Wrap in layout if needed (e.g., `layout.tsx` in same directory)

### API Route Template

Authenticated routes use the `withAuth()` HOC, which handles session, rate limit,
member lookup, admin, and live GHL membership validation, then supplies an
`AuthContext`:

```typescript
// src/app/api/path/route.ts
import { NextRequest, NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import type { AuthContext } from '@/lib/auth/types'

export const dynamic = 'force-dynamic'

export const POST = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const body = await req.json()

  // Validate
  const { valid, errors } = validatePayload(body)
  if (!valid) return NextResponse.json({ error: errors[0] }, { status: 400 })

  // ctx.memberId / ctx.userId / ctx.isAdmin are available (already authorized).
  // For admin-only routes, use withAdminAuth(...) or withAuth(handler, { requireAdmin: true }).

  // Execute (use the appropriate Supabase client; createAdminClient() only when needed)
  // ...

  return NextResponse.json(data)
})
```

### Updating Member Data

1. Mutate via an API route (RLS / `withAuth` validate access)
2. Refresh the client cache with `useProfile().refetch()` (silently re-fetches member + home course)
3. UI re-renders via React Context subscription

### Handling Auth State in Client Components

```typescript
'use client'
import { useProfile } from '@/hooks/useProfile'

export default function Component() {
  const { profile, loading } = useProfile()

  if (loading) return <Loading />
  if (!profile) return <Redirect to="/login" />

  return <div>{profile.first_name}</div>
}
```

## Styling & Theming

- **Tailwind**: Extended with LinkUp brand colors (greens, gold, cream)
- **Font variables**: `--font-lexend` (Lexend Deca) and `--font-caveat` (Caveat Brush), loaded via `next/font/local` in `src/app/layout.tsx`
- **CSS modules**: Not used; all styles via Tailwind classes
- **Dark mode**: Not configured (light theme only)
- **Pop-ups** (2026-12-14): every dialog, bottom sheet and drawer puts `popup-layer` on its `fixed inset-0` element and `popup-panel` on the box the content sits in (`globals.css`). The layer is the visible screen (`100dvh`) and the panel never grows past it and scrolls. Don't size a pop-up in `vh`: on iPhone Safari `vh` counts the screen as if the toolbars were hidden, and a member couldn't reach the waitlist's Confirm button. A panel with its own header and footer keeps `overflow-hidden` and scrolls its middle. A new pop-up gets both classes; check it at 375×667 (iPhone SE) before shipping

## Common Gotchas

1. **Never use admin client in client components**: It bypasses RLS and exposes service role key
2. **Rate limiting is in-memory**: Resets on server restart; consider Redis for production at scale
3. **Magic links expire**: Default Supabase expiry is 1 hour; check auth config
4. **VAPID keys are public/private pair**: Public key is `NEXT_PUBLIC_*`; private key is server-only
5. **GHL webhook secret must match**: Verifying webhook authenticity prevents unauthorized updates
6. **Service Worker caching**: If API changes structure, cached responses may be stale; consider cache-busting strategies
7. **Next's data cache keeps Supabase reads in server components** (Next 14.2.3): `export const dynamic = 'force-dynamic'` on a layout or page does *not* stop its `fetch`es being cached, and every Supabase query is a fetch. A server component that reads through `createAdminClient()` (no `cookies()` call first) gets the first answer forever, across deployments. Call `unstable_noStore()` from `next/cache` before the read, as `calendarLive()` does. **Route handlers that never call `cookies()` are affected too** (crons, webhooks; found 2026-12-31 when a cron never saw a due reminder): they need `export const fetchCache = 'force-no-store'` beside `dynamic`, and `fresh-reads.test.ts` fails without it. Routes behind `withAuth` read cookies first and are fine; one that reads before `cookies()` (`auth/magic-link`) needs it too

## Useful File Locations

- **Types**: `src/types/index.ts`
- **Auth context**: `src/contexts/AuthContext.tsx`, `src/contexts/ProfileContext.tsx`, `src/components/providers/SessionProvider.tsx`
- **API route auth HOC**: `src/lib/auth/with-auth.ts` (+ `ghl-validator.ts`, `types.ts`)
- **Client API helper**: `src/lib/api-client.ts`
- **Supabase clients**: `src/lib/supabase.ts` (browser), `src/lib/supabase-server.ts` (server/route/admin)
- **GHL API**: `src/lib/ghl/client.ts`, `src/lib/ghl/tags.ts` (`src/lib/ghl.ts` is a legacy shim)
- **Communities and Hosts** (2026-11-28; **no Captain since 2026-12-06**, the host model, a trial: the Captain build is the git tag `captain-model`, and `communities.captain_*` are kept for a revert — see `docs/decisions.md`): `communities` (San Diego; Riverside and Orange County next, added on **Admin → Communities**, which also moves venues between them), `courses.community_id`, `host_venues.status` (`pending`/`approved`/`revoked`, existing rows approved) — `20261128000003`, additive, nothing reads them yet. Who may do what is `src/lib/communities/permissions.ts` (pure, tested): admins everywhere; a Host posts events at their approved venues and changes only the ones they host (`canEditEvent`), names only themselves as host (`namedHostProblem`; admins may name an approved host or nobody), can't post or change a past date, and sees players without changing them (`canManagePlayers` is admins). `loadActor` (`src/lib/communities/actor.ts`) loads a member's roles, failing closed; a suspended host has none. **Events** (Release 2, in progress): `events`, `event_registrations`, `event_series`, `courses.booking_window_days` (60) and `courses.unconfirmed_warning_days` (6; Aviara 30) — `20261128000004`, additive, nothing reads them yet. Managed on **Admin → Calendar** (`src/app/(admin)/admin/calendar`: list, new event, repeating series, edit, confirm with course + actual tee time, cancel; **Email all players** on each date heading (`DayEmailDialog`, `GET`/`POST /api/calendar/manage/day-email`, rules and drafts in `src/lib/events/day-email.ts`, tested; admins only): one email each to the day's hosts and joined players (late requests included, waitlist if ticked, the venue filter respected), from a Rain delay / Course closed / Tee time change / CPO (cart path only, hole numbers left as ___ to fill) / Blank draft, plus a push unless unticked and a copy to the admin; greg@linkup.golf is copied on every send (`DAY_EMAIL_ALWAYS_COPY`); **Shuffle sheet players** beside it (Greg, 2026-12-15; `ShufflePlayersDialog`, `GET /api/calendar/manage/shuffle-players`, rules `src/lib/events/shuffle-players.ts`, tested): the day's hosts, joined players (late requests marked) and named guests per venue in tee-time order, copied tab-separated (Name, Title, Company, LinkedIn, Email, Phone, no header) to paste into the Foursome Shuffle sheet (`docs/foursome-shuffle/Foursome Shuffle.xlsx`), or downloaded as CSV; reads only; the edit screen's **Players** section (`EventPlayersPanel`, `/api/calendar/manage/[id]/members`) adds a member straight in — past the windows and a full event, with the "You're in" notice — and removes one silently, telling neither them nor the waitlist, so a swap is quiet) through `GET`/`POST /api/calendar/manage` and `PATCH`/`DELETE /api/calendar/manage/[id]`, which apply the Host rules (`loadActor`, `canManageEventsAt`) and stamp `changed_at` on a material change. **No daily limit** (Greg, 2026-12-15): a venue-day holds as many foursomes as are posted, and sign-ups are bounded only by each event's own slots; `courses.max_players_per_day` is read only by the old booking screens; member notifications for changes are not built yet. **New events are announced to every active member by push only, never email** (Greg, 2026-12-20; `noticePosted`, words in `src/lib/events/announce.ts`, pure, tested in `event-announce.test.ts`): anything posted through `POST /api/calendar/manage` away from the tee-sheet-synced venue (Aviara), one notification for a whole series, also kept in the app's Notifications list; not to the event's host or anyone that host keeps out (`keptOutByHost`, and if that can't be read nobody is told). Import, copy and the tee sheet sync announce nothing. Members are told by push + email (`src/lib/events/notify.ts`, templates `event*` in `src/lib/push.ts`, wording `src/lib/events/notices.ts`): on joining a slot (tentative or confirmed), on confirmation (with date/time/price changes called out and the free-cancel line), on a change, on cancellation, and the whole waitlist at once when a slot opens. Admins get `eventRosterChangedForAdmins` (who to add to or take off the club's tee sheet, and who's playing now) for every slot a member takes or gives up; a late request sends its own notice instead; away from the tee-sheet-synced venue the host gets `eventRosterChangedForHost` too. **Tee sheet sync** (Aviara; `20261129000003`): the Chrome extension `chrome-extension/aviara-sync` reads the club's EZLinks portal in Greg's own session and posts it to `POST /api/tee-sheet-sync` (Bearer code made on Admin → Tee Sheet, hashed in `app_settings`); the app plans the changes (`src/lib/tee-sheet/plan.ts` + `names.ts`, pure, tested), the extension makes them one slot at a time with a read-back, and posts the sheet again. `tee_sheet_syncs` is the history; `/api/cron/tee-sheet-reminders` (hourly, acts at 8/12/16/20 venue time) says when no sync has run. On days with several foursomes it matches by day, not tee time (Greg pairs people up the evening before) and changes are only made on a click (`manual`). Never touches tee times, slot 1, guest placeholders or a name the app can't explain. **Daily booking** (Greg, 2026-12-17; extension 1.2.0, setting "Book a foursome every day", off by default, production only): at every sync (extension 1.4.0; once a day before) it books one foursome on every date after Greg's latest Aviara reservation up to the portal's last open date (`SearchMaxDate`, 60 days), skipping dates he already holds. **Tee times that open up later** (Greg, 2026-12-26): each sync also looks again at the earlier dates with no reservation and no event on the calendar (`openDays`, answered as `open`; from `OPEN_DAY_MIN_AHEAD` = 4 days ahead, so the club's 72-hour open-places email still goes; at most 10 booked a run; still nothing free is not reported). A date with an event cancelled on the calendar is never booked again, group days included. 12:08, else 12:00, else 12:17, else the earliest free for four from 12:00 to 12:35, else the date is skipped (retried while it's still after the latest reservation). From the clocks going forward (Mar 14, 2027) it takes 1:30 PM only (`SUMMER_RULE`, Greg 2026-12-17), and a missed summer date names the nearest open times. **Group days** (Greg, 2026-12-18): dates listed on Admin → Tee Sheet (`app_settings.tee_sheet_group_days`, `PUT /api/admin/tee-sheet`) get four foursomes at consecutive tee times instead of one (`pickGroupTimes`: each within 10 minutes of the last, the first at 12:00 or 12:08 in winter, 1–2 PM in summer; fewer in a row if that's all that's free, Greg emailed, and topped up next to them on later runs); the daily foursome is one of the four; the portal's same-day clash with his other tee times is expected there; each tee time is its own calendar event. Rules in `src/lib/tee-sheet/booking.ts` (pure, tested in `tee-sheet-booking.test.ts`; `MAX_DAYS_PER_RUN` 10); `POST /api/tee-sheet-sync` `booking_days` (which dates, and the rule) and `booked` (`src/lib/tee-sheet/booking-store.ts`: the day's one event confirmed with the course at the time booked, or a new one — lead host, 1 foursome, the venue's latest price — and admins emailed `teeTimesBookedForAdmins`; a date missed for the same reason is reported once). The extension books with the portal's own requests as recorded from Greg's booking (`portal.js` `bookingSetup`/`teeTimes`/`book`: search → reservation → cart/add → getallitems → holdreservation → checkteetimeconflicts → finish), abandoning anything that would cost money or isn't exactly the tee time chosen. **Book now** in the extension runs it on demand. **Searches are paced** (2026-12-27, extension 1.5.0, after Aviara answered 429): 8 seconds apart, 5 earlier empty dates a run in turn, and a refusal rests all booking for 6 hours (`search`, `openToLookAt`, `rest` in `background.js`); never call `teeTimes` except through `search`. Each run first brings the calendar up to the club's sheet: every reservation dated after the venue's last scheduled event gets an event the same way (`reservationsToCatchUp`; a date with two reservations is left to Greg), emailed as `teeSheetEventsAddedForAdmins` — Aviara held rounds to Feb 13, 2027 while the calendar stopped at Feb 4. The extension opens in its own movable window (not a drop-down) and has **Record a booking** (`recorder.js`), which notes the portal's requests while a booking is made by hand, for when the portal changes. `/api/cron/event-unconfirmed-warnings` (daily 16:00 UTC, public in middleware, checks `CRON_SECRET`) warns the host — and at the tee-sheet-synced venue, or with no host, the venue's lead host (all admins if none) — once, `unconfirmed_warning_days` out. **The switch-over is a switch**: Admin → Calendar → **Make it live** (`app_settings.community_calendar_live`, `20261128000008`; `src/lib/calendar/live.ts`, read in the `(app)` layout into `CalendarLiveProvider`, cached 30 s, unreadable = off). Live: the menu's Book tab opens /calendar, `/book` sends its tee-time screens there (My bookings stays), and `POST /api/bookings/create` answers 409 `calendar_live`. Members see and join events on **/calendar** (`src/app/(app)/calendar`): the top of the screen is the community's month grid (`EventMonthGrid`, the same look Book's grid had — occupancy bar, the faces of who's signed up above each date, venue names, a dot on days the member plays), and tapping a day shows one **Who's playing** list per venue (every foursome together, each person once, not split by tee time: `src/lib/events/day-players.ts`, pure, tested; `EventFaces.tsx`) and that day's events underneath; All events / My rounds, a Filters panel (venue, open slots, group size, member name) that narrows grid and day together, and a link to rounds booked before the calendar; join (a tap anywhere on a joinable event card opens Join, as a tee time did on Book; 2026-12-07, after a member tapped the time and took it for broken; guests as below), waitlist, take an open slot, cancel — `GET /api/calendar`, `POST /api/calendar/[id]/{join,claim,cancel}`. Calendar routes live under `/api/calendar`, apart from `/api/events` (Member Events, a different feature). Former members can't join or claim. **Guests** (Greg, 2026-12-20; `src/lib/events/guests.ts`, pure, tested in `event-guests.test.ts`): one non-member guest per member per calendar month of the round, across every event (`GUESTS_PER_MONTH`, counted by `guestsByMonth`). Where: every event at San Diego's synced venue (Aviara), whatever the venue's switch says; none at a San Diego hosted single foursome (2+ foursomes there follow the venue's switch); in every other community 1 for a whole single-foursome event, and any event with 2+. `courses.max_non_member_guests` is read only by the old booking screens. Where guests are welcome a member may name more (up to 3) and say who they are (`guest_note`, sent on with the request, not stored): the extra ones hold their slots but are tentative (`event_registrations.guests_requested`, the last in `guest_names`, `20261220000001`) until the event's host or an admin presses Approve or Decline on the event's row (`PATCH /api/calendar/manage/[id]/members { guests: true }`, `answerGuestRequest`); the member, host and admins are told (`eventGuests*` templates). An unapproved guest is left off the tee sheet, contact list and shuffle list (`approvedGuests`). The email concierge reads each event's rule (`guestRule`) on its calendar line and answers only for the venue asked about. **Late requests** (Greg, 2026-11-29): events are open from today to `booking_window_days` (the 3-day join-only window no longer applies to the calendar); a slot joined or claimed less than 72 hours before the tee time (`isLateRequest`, venue time, actual tee time) is held with `event_registrations.awaiting_confirmation` (`20261129000001`) — the member sees and is emailed Greg's tentative wording (`LATE_REQUEST_MESSAGE`), admins get `eventLateRequestForAdmins`, and the event's **Players** section shows Confirm / Cancel booking (`PATCH /api/calendar/manage/[id]/members`, `answerLateRequest`), which email the member (`eventRequestConfirmed` / `eventRequestDeclined`). Cancelling one is free; reminders skip it until confirmed; Admin → Calendar's list counts them. Joining, claiming a waitlist slot and cancelling go through locking SQL functions (`join_event`, `claim_event_slot`, `cancel_event_registration`, `20261128000005`) via `src/lib/events/join.ts`, after the rules. Rules in `src/lib/events/rules.ts` (slots, joining, late requests, waitlist, guests, cancel terms, what changed, unconfirmed warning) and the repeating-series tool in `src/lib/events/series.ts` (`AVIARA_SERIES_2027`: 286 events from 2027-01-20), both pure and tested. **One community at a time** (2026-12-06): Admin → Communities (admins only; `GET`/`POST /api/admin/communities`, `PATCH /api/admin/communities/[id]`, input rules `src/lib/communities/admin.ts`) edits name, GHL membership tag, timezone and whether members see it, and moves venues (`PATCH /api/admin/courses/[id] { community_id }`). Members start on their own community (`homeCommunity` in `src/lib/communities/home.ts`; `GET /api/communities` returns `{communities, home}`) and the **Community** filter (`src/components/communities/CommunityFilter.tsx`, state in `src/hooks/useCommunity.ts`, kept in localStorage) switches the calendar (`inCommunity` on the venue's `community_id`) and the directory (`GET /api/members?community=<id>`) to one other; it's greyed out while there is one community. Any member may join any community's events. A new community's GHL tag must also be added to `src/lib/ghl/tags.ts` and `COMMUNITY_BY_TAG` before its first member. **Orange County and Riverside** (2026-12-06, `20261206000003`, added hidden): members `member-active-oc` / `member-active-riverside` (`COMMUNITY_MEMBER_TAGS`: no fixed course, so the sync makes the community's first active venue by name their home course, or none until it has one; they're members either way), hosts `host-oc` / `host-riverside`. **Lead host and tee sheet** (2026-12-06, `20261206000001`): what was the Captain venue is two venue settings on Admin → Courses — `courses.lead_host_member_id` (an active host approved there; the default host for new events, `leadHosts` in `src/lib/events/manage.ts`) and `courses.tee_sheet_synced` (at most one venue, `isSyncedVenue`; the tee sheet sync reads it in `src/lib/tee-sheet/load.ts`)
- **Two-way profile sync with GHL** (2026-11-26): rules in `src/lib/ghl/profile-fields.ts` (pure, tested) — organization (GHL's built-in Business Name, `companyName`, only), title (`contact.title`, the single-line one), LinkedIn, non-profits, date of birth (standard field) and gender (tags `gender-male` / `gender-female` / `gender-pns`) go both ways; community comes from the membership tag (`COMMUNITY_BY_TAG`). App → GHL is `src/lib/sync/profile.push.ts`, called by `PATCH /api/profile`, `PATCH /api/profile/private` and the survey's `PUT /api/match-survey` **before** saving locally — a GHL failure refuses the save (502), since the next GHL → app sync would otherwise revert it. GHL → app is `syncProfileFromGhl`. Gender and date of birth are private: stored in `member_match_profiles` (`src/lib/members/private-fields.ts` creates an *off* row if there is none) and gender tags are stripped from `members.ghl_tags` (`withoutGenderTags`). Name, email and phone remain GHL → app only
- **Cancellation policy**: `src/lib/cancellation/policy.ts` (tiers, quotes, invoice line — pure), `src/lib/cancellation/fees.ts` (record → invoice → settle), `src/lib/stripe/client.ts` (server), `src/lib/stripe/config.ts` (is it on), `src/lib/stripe/customers.ts` (a member's Stripe customer), `src/components/providers/CancellationPolicyProvider.tsx`, `/more/payments`
- **Credit wallet**: `src/lib/credits/index.ts` (pure rules + loaders), `src/lib/credits/coupons.ts` (credit → GHL coupon), `src/lib/credits/redeem.ts` (manual fallback)
- **Payment options**: `src/lib/bookings/payment-options.ts` — `courses.payment_options` (`pay_now`, labelled **Pay on App** = the `payment_url` checkout, the column default; `pay_at_club`) and `bookings.payment_method = 'pay_at_club'`, which takes a round off the FIFO payment gate. Such a round reads **"Paying at club"** (`PAY_AT_CLUB_LABEL`, `settlingAtClub`) wherever it's labelled, member and admin alike — one label, because nothing in the app is ever told the club was paid, and a club-only round is created `payment_confirmed`, so a second "Paid at club" stage claimed the money had arrived before the member left the house. Where the venue takes both, the member chooses it via `POST /api/bookings/[id]/pay-at-club` (only once the status is `availability_confirmed`). Where it's the venue's **only** option there is nothing to choose, so `POST /api/bookings/create` writes it onto the rows at insert (`create_bookings_for_day` takes `payment_method` — see `20260926000001`) and the confirmation screen states it instead of offering a button. Such a round also opens at `PAY_AT_CLUB_BOOKING_STATUS` (`payment_confirmed`) rather than `NEW_BOOKING_STATUS`: there is no payment for the app to wait on, and left at `availability_confirmed` it would sit on the FIFO gate and outside the post-round survey forever. `POST /api/bookings/[id]/players` applies both to added guests (`add_players_to_booking` takes `payment_method` — see `20260926000002`). Two consequences are handled in place: the GHL bookings webhook ignores an `availability_confirmed` event on a pay-at-club row (it would move the round backwards and push "payment due" for money we aren't owed), and the admin bookings page counts revenue through `isLinkUpRevenue`, which excludes pay-at-club — that money goes to the club, not LinkUp. Hosting forms don't ask: a venue a host brings in is created on `HOST_DEFAULT_PAYMENT_OPTIONS` (pay at club), and listing a round at an existing venue leaves that venue's options alone. `courses.payment_url` is required **only** where Pay on App is offered — `requiresPaymentUrl` / `canTakePayment` in the same file are the one definition, read by the admin course form, `POST`/`PATCH /api/admin/courses`, course approval, and the four venue queries that decide what members see (`GET /api/courses`, `/api/bookings/availability`, `/api/bookings/playing`). A pay-at-club venue with no link is listed and bookable; a Pay on App venue without one can't be saved, approved, or shown
- **Non-member guests**: `src/lib/bookings/guest-policy.ts` — whether a venue takes them (`courses.allow_non_member_guests`, off by default) and how many one booking may bring (`courses.max_non_member_guests`, any whole number from 1, default 1, `20261104000001`). The admin venue form shows the number field only while the switch is on; the number is kept when it's switched off. Counted across the whole booking (`withinNonMemberGuestLimit`), so Add player counts the guests already seated. Both booking routes, the confirm screen, the Add player sheet and the admin booking drawer read `maxNonMemberGuests`. There's no ceiling of the app's own — the tee time's open spots still bound a booking as a whole; the course routes refuse a value that isn't a whole number ≥ 1 (`parseMaxNonMemberGuests`) rather than guess
- **Become a Host was removed** (2026-12-06): a form on the website goes to Greg, who adds the `host` tag in GHL or doesn't. `src/lib/hosts/provisioning.ts` is down to `hostUserIdsForCourse` (who already staffs a venue's calendar when an admin sets it up). A club not on LinkUp is proposed by name and website, no dates (`NewClubFields`, `src/lib/hosts/new-linkup.ts` → `POST /api/courses/request`, which tells admins with `venueProposedForAdmins`)
- **Host events (host-facing)** (2026-11-30): `/host/events` is the community calendar for a Host — list (theirs, or all at their venues), new event, repeating series, edit, confirm with the course, cancel, and who's playing — through `GET /api/calendar/manage?as=host` (only venues they host at, even for an admin) and the same write routes as Admin → Calendar. The row, dialogs and series are shared: `src/components/calendar/ManageEvents.tsx`; `can_edit` / `can_manage_players` on each event are the server's word
- **Past rounds** (`/host/rounds`): the old-style rounds (`hosted_events`). Nothing creates one any more (`POST /api/host/events` is gone); a host still marks who came and uploads the proof photo, and an admin credits it. Rounds still ahead reach the calendar by Admin → Calendar → Copy other rounds. Each row shows the roster as a stack of faces (`PlayerFaces` → `RoundPlayersSheet`); `players.length` is the headcount and excludes the host. **Attendance**: `hosted_event_attendance` (`20261001000001`), one row per member marked present; `POST /api/host/events/[id]/attendance` takes the whole set, kept to that round's roster; window `canMarkAttendance` = `canUploadProof`. `PATCH /api/host/events/[id]` (edit/cancel) has no screen.
- **Your Host Profile and Meet Our Hosts** (2026-12-22): `/host/profile` (hosts only, by the `/host` gate) is how a host introduces themselves: photo, name, title, business, club, club website, town, LinkedIn, a message, and their exclusions and exceptions (the same lists as **Host → Members**). `/meet-the-hosts` (**hosts only for now**: `MEMBERS_SEE_HOSTS` in `src/lib/hosts/profile.ts` is false until Greg says to show it; then members, under More → Community) lists every active host, club or no club: sortable by each column, searched by club name and town, a tap opens the message and LinkedIn. **Exclusions are never sent to members.** Rules `src/lib/hosts/profile.ts` (pure, tested in `host-profile.test.ts`), reads/writes `profile-store.ts`, routes `/api/host/profile` and `/api/hosts`, table `host_profiles` (`20261222000001`, RLS on, no policies). A save goes to GHL **first, in one request** (`pushProfileToGhl` with `club`), and is refused if GHL can't take it; this is the one place a member's **name** goes app → GHL. The club lives in three GHL contact fields made by hand, `host_club`, `host_club_website`, `host_club_town`; until they exist it is saved in the app only and an error is logged. GHL → app is `src/lib/sync/host-club.sync.ts`. The message is app only. The host's club is theirs to word: it never renames the venue in `courses`, which only supplies the starting name and town. An exception is taken back with `PUT /api/host/restrictions { restricted: null }`
- **Hosts are paid in free membership and exclusivity** (2026-12-06): the $150 photo credit is retired (photo, reminder cron and admin screen removed; credit already earned stays). **Activity**: Admin → Hosts → Activity (`HostActivity`, `GET /api/admin/hosts/activity?from&to=YYYY-MM`, rules `src/lib/hosts/activity.ts`, tested) — events posted per host per calendar month against `EXPECTED_EVENTS_PER_MONTH` (2), short months in red, and every event sortable by month or host; nothing automatic. **Restrictions**: a host restricts members one by one from the events they host (`host_member_restrictions`, `20261206000002`, RLS on, no policies) on **Host → Members** (`/host/members`, `GET`/`PUT /api/host/restrictions`; likely competitors flagged, never applied automatically). A restricted member can't see or join that host's events: `/api/calendar` filters them, join/claim answer 404, the concierge's calendar leaves them out (`src/lib/hosts/restrictions.ts` pure + tested, `restrictions-store.ts`; fails open). **Exclusions** (Greg, 2026-12-19): on the same screen a host also keeps out whole industries (the profile's `industry_category`, exact) and jobs (typed words, all found as whole words in the member's title + company, any form: manager/management), which apply automatically to whoever matches now or later; a host's choice about one person (Keep out / Allow) always wins, and a host never excludes themselves. Who would be kept out is previewed before Save. `host_exclusions`, `host_exclusion_exceptions` (`20261219000001`, RLS on, no policies); rules `src/lib/hosts/exclusions.ts` (pure, tested; the screen previews with the same function), `ExclusionsCard`; `loadViewerRestrictions` folds both into `restrictedBy`, so the calendar, join/claim and concierge need nothing more. `/api/cron/host-member-reviews` (hourly at :30, public in middleware, checks `CRON_SECRET`, `?dry=1`) sends every active non-admin host new members' name, title, company and LinkedIn (`hostReviewOfNewMembers`), once per member (`host_review_notices`)
- **Naming a person in a list**: `nameOrEmail` in `src/lib/utils.ts` — their name title-cased where we hold one, their email address where we don't, `''` where we hold neither so the caller supplies its own last word. A member row can genuinely carry no name: a non-member guest is provisioned from an address and a phone number, and GHL will hold a contact whose first and last name are both blank. Every list of people printed "Member" for those, which is the one thing a list of people must not do — four rows reading "Member" are four people the reader can't tell apart. An address is never title-cased; it has to stay as it is to be recognised, which is why the callers no longer apply `titleCaseName` or a `capitalize` class on top. The address travels **only where it's the label**: `CalendarPlayer.email`, `MemberCard.email` / `BookedAttendee.email` / `EventPlayer.email` are set for a nameless member and absent for everyone else. `booker_name` on `GET /api/bookings` and in `pending-payment.ts` is resolved server-side the same way, so the client prints it as it comes
- **Host by GHL tag** (2026-11-30; **`host-<community>` since 2026-12-06**, e.g. `host-san diego`: `HOST_COMMUNITY_TAGS` in `src/lib/ghl/tags.ts`, tag → community slug, one row per community; the old `host` is still read, naming no community, until production is converted). Hosts are tied to venues, venues to communities, and the tag names the host's community: a host is offered, can post, and can be given venues only in it (`src/lib/hosts/community.ts`, pure + tested, applied in `loadActor`, `hostOptionsByVenue` and `PUT /api/admin/hosts/[id]/venues`). The host tag makes the `hosts` row (`ensureHostRow`) at sign-in, by webhook, nightly, or at the next request after the tag changes (`roleTagsChanged` in `withAuth`); **removing it suspends the host** (`syncHostStatus` in `src/lib/sync/roles.sync.ts`, 2026-12-06), so the tag alone starts and ends a host and the admin screen no longer suspends. **A host is a member of their community** (2026-12-12): `host-<community>` counts as membership there (`communityMemberSlugs`, `hasHostMembership`) — active member row, the community's home course (the one its membership tag gives, else its first venue), the directory (`holdsCommunityMembership` takes the community slug), Curated Introductions and the Community Mix — but it is not in `MEMBERSHIP_TAGS` (no GHL membership workflow, no membership dates, no referral commission), and the old `host` tag gives none. It grants no venue: an admin ticks those on **Admin → Hosts → Manage** (`VenuesCard`, `PUT /api/admin/hosts/[id]/venues`), which is what puts them in the host list on Admin → Calendar.
- **Club rules** (2026-12-14): a venue's own rules (no phones, no hats in the clubhouse, no golf shoes in the parking lot), free text one per line, stored in `courses.booking_rules` (relabelled "Club rules"; no migration). Hosts edit them for the venues they're approved at on **Host → My Venues** (`/host/venues`, `GET`/`PUT /api/host/venues`, venues from `loadActor`), admins on the venue's admin form. `GET /api/calendar` returns them as `venue.club_rules`; members see them folded on each event card and open in the Join sheet (`src/components/venues/ClubRules.tsx`), and on the old Book screen's venue sheet. Rules in `src/lib/venues/club-rules.ts` (`parseClubRules`: tidied, blank clears, 2,000 characters; `clubRulesLines`; pure, tested in `club-rules.test.ts`); every write path goes through `parseClubRules`
- **Venue short names** (2026-12-20): the calendar's month squares print `venue.short_name` from `GET /api/calendar`: `courses.short_name` (`20261220000002`, typed on the venue's admin form), or, when that's null, the name without "The", "Golf Club", "Country Club", "Resort", a leading hotel brand and the like (`autoShortName`, `src/lib/venues/short-name.ts`, pure, tested in `venue-short-name.test.ts`). Only the month squares use it; everything else prints the full name
- **Host scheduling** (old rounds): `src/lib/hosts/schedule.ts`. A round holds tee time → tee time + `courses.meeting_duration_mins`; two hosts may not hold overlapping blocks at one venue. Checked on host event create/edit, on hosted-event approval, and before a venue's calendar is created in `PATCH /api/admin/courses/[id]` (409 naming the clash)
- **Caching**: `src/lib/cache/index.ts`, `src/lib/cache/keys.ts`
- **Errors**: `src/lib/errors/app-error.ts`
- **Activity tracking**: `src/lib/activity/areas.ts` (registry + path map), `src/lib/activity/log.ts` (server), `src/lib/activity/track.ts` (client), `src/lib/activity/report.ts` (roster page sizes), `src/components/providers/ActivityTracker.tsx`, `src/components/admin/ActivityCharts.tsx`
- **Validation**: `src/lib/validation.ts`
- **Rate limiting**: `src/lib/rateLimit.ts`
- **Middleware**: `src/middleware.ts`
- **Utilities**: `src/lib/utils.ts`
- **Push notifications**: `src/hooks/usePushNotifications.ts`, `src/lib/push/pushService.ts`
- **Email notifications**: `src/lib/notify.ts` (both channels), `src/lib/email/template.ts` (the one layout, pure), `src/lib/email/send.ts` (recipients + absolute URLs + per-recipient unsubscribe), `src/lib/email/client.ts` (Resend, single + batch), `src/lib/email/suppression.ts` (who we've stopped mailing), `src/lib/email/unsubscribe.ts` (signed tokens, pure), `src/lib/email/webhook.ts` (Svix verification, pure). `POST /api/admin/email-test` runs the whole path and reports each stage
- **Announcement email audience**: `src/lib/announcements/recipients.ts` — `announcements.email_tags` / `email_member_ids` narrow **only the email**; the post and the in-app notification always go to the community. Both empty means **no email at all** — there is deliberately no "email everyone", since a broadcast to every address we hold is the send most likely to collect the bounces and complaints that cost us the sending domain, and the post plus the in-app notification already reached the community. Every row written before `20260930000002` reads as naming nobody, which is right for it: its email went out when it was published. Tags resolve inside the course's active members (a tag is a segment, and the post links to a feed only its members can open); members picked by name are honoured as picked. Read off the row rather than the request, because a post held for moderation is emailed when `PATCH /api/admin/announcements/[id]` publishes it, days later. `resolveEmailAudience` always returns a list, never null: `notifyCourse` / `notifyFocusMembers` read `{ emailMemberIds }` as "the same audience as the push" when it's undefined, so handing them null would mail the whole community — the one thing the picker exists to prevent. The admin form states what empty means where the admin can read it before publishing
- **Whose round a booking row is**: a booking has been one row per player since
  20260612 — the booker, each member added by name, each non-member guest — and
  `bookings.player_member_id` is what says whose seat a row is. It's the only
  link `GET /api/bookings` reads besides `member_id`
  (`.or(member_id.eq.<me>,player_member_id.eq.<me>)`), and the invited member's
  card is built from the sibling rows fetched alongside it (same booker, date,
  tee time and `created_at` — one statement, so one `now()`). A non-member guest
  is provisioned a GHL contact, the access tags and a member row at booking time
  (`src/lib/bookings/non-member-guest.ts`), so they can sign in — and used to
  open the app to no rounds at all, because their seat carried only
  `guest_name`. `provisionNonMemberGuest` now returns the member id and
  `linkGuestToMember` writes it onto that row (`is null` guarded: two seats
  naming the same new guest race through provisioning). `20261002000001`
  backfills every row it already created and adds `player_member_id =
  auth.uid()` to the bookings select policy, so being named on a row is its own
  reason to read it — a guest brought to a club they hold no membership at
  otherwise couldn't. A booking made *before* 20260612 is one row with
  `players = N` and no `additional_players`: nothing recorded who those people
  were, so there is no row to give them and nothing tries
- **Admin bookings layout**: a date heading, and under it one tree per tee
  time (`groupByTeeTime` in `src/app/(admin)/admin/bookings/page.tsx`): the
  time is the root, with no card around it, and each booking is a branch drawn
  as an unlabelled box
  (`groupBySlot`) — a solo booking is a box of one, a group booking keeps its
  players in one box, booker first. Nothing collapses. Trees run by tee date,
  latest first, then by tee time through the day; boxes in the order they were
  booked. **Move** is on every row but live only on a box's first, because it
  moves the whole group. Rows carry no status picker, payment reminder or price —
  the tee time's header holds the status counts and the total. The dates used to be ordered by whichever held the newest booking,
  which left them in no order at all
- **Admin → Calendar's checks** (2026-11-30, `CalendarCheckDialogs`): **Aviara hosts** (`src/lib/events/lead-hosts.ts`) and **Check old bookings** (`src/lib/events/old-bookings.ts`), both previewed with ticks and silent. The list shows every event's players. A new event's host starts as the venue's lead host, else its only approved host; editing an event with no host leaves it with none
- **Admin → Past bookings** (2026-11-30): the old booking list, last in the admin menu. While the calendar is live its **+ New booking** / **+ Add player** are hidden, since a round added there isn't on the calendar or Aviara's sheet; switching the calendar off brings them back
- **Admin adds players by name**: `src/lib/bookings/admin-players.ts` (pure, tested) and `POST /api/admin/bookings` — from `/admin/bookings` (**+ New booking**, or **+ Add player** on any tee time, which opens the same drawer on that venue, day and time) an admin puts anyone on any tee time with a name (required) and an optional email and phone. No member/guest choice, nothing on the list saying which, and no limits: not the venue's guest setting, four to a booking, the daily cap, the open-days window or the payment gate; the time can be typed, so a full tee time takes it (GHL appointments use `ignoreFreeSlotValidation`). Each player: an email with an account → the seat is their own round (`member_id` them — in their app, reminded, who's playing); an email with no account → GHL contact + guest login (`provisionNonMemberGuest`), then the same; no email → a GHL contact from the name/phone so the seat comes off GHL's supply, no login. A player with no account is a named seat under the admin (`guest_name`), hidden from the admin's own My Bookings by `isSeatAdminRecordedForOthers` in `GET /api/bookings`. `bookings.added_by_admin_id` (`20261128000001`) marks all of them; the admin list shows each as its own box, name only. Every one is "Paying at club" (`payment_confirmed`), so none sits on the payment gate. Players with an account get `bookingMadeForYou`; the playing host is seated if it's the day's first foursome. A seat GHL couldn't take is still saved, and the admin is told which
- **Playing host (Aviara)**: `src/lib/bookings/playing-host.ts` — `courses.playing_host_member_id` (Greg Lipper at Park Hyatt Aviara, set by `20261127000001`) plays in the **first foursome booked each day**: `POST /api/bookings/create` calls `seatPlayingHost`, which runs `seat_playing_host` (same advisory lock as `create_bookings_for_day`) to insert a free `bookings.playing_host` row (`payment_confirmed`, `amount_charged` 0) in that tee time and then books his GHL appointment, so members see 3 spots open. It is decided **once per venue-day** (`playing_host_days`): he is not moved when someone later books an earlier tee time, not re-added after an admin deletes his seat, and not given a second seat if he was added to someone else's booking that day; where he booked the foursome himself, that booking **becomes** the Host seat (free, `payment_method` null, `20261127000002`). Host seats are never under the cancellation policy (`cancellation_policy_applies` false) and `bookingAmountDue` prices them at 0; a first foursome booked full leaves the day undecided, so he joins the next one. On `/admin/bookings` the seat wears a **Host** chip and a **Replace** button (`POST /api/admin/bookings/[id]/playing-host`: GHL appointment for the new member first, then the row, then the old appointment removed; the new member is notified); **Delete** removes him outright. A venue with a playing host draws no calendar-user "Host" line on the tee sheet (`showsCalendarHost` in `loadVenueHosts`) — that line is what put "Greg 2" above every Aviara tee time. The GHL bookings webhook ignores a payment-due stage on the seat, as it does for pay-at-club. Nothing seats him when an admin **moves** a group onto a new day
- **Booking lead time**: `src/lib/bookings/lead-time.ts` — inside `JOIN_ONLY_WINDOW_DAYS` (3: today, +1, +2) a venue-day with **no bookings** is closed, and one with any booking stays open to everyone. One booking is enough, since the first booking is what opens the day. An admin can also force a venue-day open by hand — **Open days** on `/admin/golf-events`, stored in `course_open_days` (`20261015000001`), `GET`/`PUT /api/admin/courses/[id]/open-days`. `loadForcedOpenDays` (in `src/lib/bookings/availability.ts`) feeds `dayIsBookable`'s `forcedOpen` at all three readers; it lifts only the window — the calendar still needs a tee time and the daily cap still applies — and an unreadable table opens nothing. Only a day inside the window can be opened. Read by `venueAvailabilityForMonth`, `coursesWithAvailabilityOn` and `POST /api/bookings/create` (which enforces it — a month left open in a browser goes stale). "Today" is the venue's own timezone; day arithmetic is on UTC midnights so a DST boundary can't round a day to zero. `openSpotsByDate` passes `joinOnlyWindowDays: 0` — a host listing a round IS the venue being asked, and members reserve against `hosted_event_registrations` rather than `bookings`, so there would never be a booking to satisfy it
- **Day occupancy / tee sheet**: `src/lib/bookings/occupancy.ts` — the month grid's day cell reads "3/12" (seats taken / seats the day holds, summed over the venues the day lists), replacing the old "1P"/"2Ps". **Below md it is drawn, not written**: a cell there is about a thumb wide with the date centred in it, so the fraction became a full-width bar across the top of the cell — `occupancyPercent` for the fill, `occupancyLevel` for the colour (open / busy from three quarters on / full). The digits stay where there's room for them: the cell from md up, the day's agenda card (which now carries "3/12 spots" beside the price), and the accessible label at every width. `bookedSpots` and `totalSpots` come from `CalendarOpening`; `totalSpots` is derived as booked + open because either the calendar's seats or `max_players_per_day` can be the smaller bound. `src/lib/bookings/tee-sheet.ts` arranges a day as venue → host → tee time → players, and `src/lib/bookings/venue-hosts.ts` resolves the host from the venue's GHL calendar (`teamMembers[isPrimary]`, via `pickCalendarAssignee`) — not from `host_venues`, which grants the right to list rounds rather than saying who is there. Name from `hosts.name` first, the GHL user second, no host row if neither. Delivered on `GET /api/bookings/availability`, which is already reading those calendars.
  **A full venue-day is listed, not dropped** — `openSpots: 0`, `openSlots: 0`, no `tees` — so the calendar can show that a round is happening and nobody can join it; a day with nothing open *and* nobody on it is still absent. `openingIsFull` is the one check, and every surface that offers a booking asks it: the agenda card (which opens the tee sheet instead of the booking sheet, and reads "Full"), the pinned dock, `openDayDetail` on /book, `nextOpeningForCourse` and `GET /api/courses/[id]/available-dates`. Within a day, bookable venues sort before full ones.
  **The list and the count are reconciled on purpose.** The cell counts seats held against the venue's cap (everything but `cancelled`/`waitlist`, which is what `create_bookings_for_day` enforces); the tee sheet can only name members whose round is going ahead (`PLAYING_STATUSES`) and never a non-member guest, who has no profile. `buildTeeSheet` takes the day's seats and reports `listedSeats` / `unnamedSeats`, and the sheet says the remainder out loud rather than leaving two numbers that disagree. `distinctPlayers` counts people, not rows — a member out twice is one member
- **Tests**: `src/__tests__/`, `vitest.config.ts`
- **DB migrations**: `supabase/migrations/`
- **Config**: `next.config.js`, `tailwind.config.ts`, `tsconfig.json`
- **PWA manifest**: `public/manifest.json`
- **Vercel cron config**: `vercel.json`
