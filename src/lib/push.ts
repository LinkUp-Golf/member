// ============================================================
// LinkUp Golf — Push Notification Utility (public API)
//
// Server-side only.  All heavy lifting is in lib/push/.
// This file re-exports the high-level helpers used elsewhere
// in the codebase (cron routes, webhook handlers, etc.).
// ============================================================

export type { PushPayload, SendResult } from './push/types'
export {
  sendToUser   as sendPushToMember,
  sendToUsers  as sendPushToMembers,
  sendToAll    as sendPushToAll,
  logNotificationsOnly,
} from './push/pushService'

import { createAdminClient } from '@/lib/supabase-server'
import { sendToUsers } from './push/pushService'
import type { PushPayload, SendResult } from './push/types'
import { titleCaseName } from '@/lib/utils'
import { MY_BOOKINGS_PATH, MEMBERSHIP_CHECKOUT_URL } from '@/lib/constants'
import { CONTACT_LIST_NOTICE } from '@/lib/events/contact-list'
import { formatDay } from '@/lib/partners/trial'
import type { PayoutMethod } from '@/types'

/** "A", "A and B", "A, B and C" — names as they read in a sentence. */
/** "Now playing, 3 of 4: …" for a roster alert. */
function playingLine(players: string[], slots: number): string {
  return players.length
    ? `Now playing, ${players.length} of ${slots}: ${listNames(players)}.`
    : `Nobody is signed up now (${slots} slots).`
}

export function listNames(names: string[]): string {
  const clean = names.map(n => n.trim()).filter(Boolean)
  if (clean.length <= 1) return clean[0] ?? ''
  return `${clean.slice(0, -1).join(', ')} and ${clean[clean.length - 1]}`
}

// ---- sendPushToCourse ---------------------------------------
// Fetches all active member IDs for a course, then dispatches.
// Kept here because it needs a Supabase query that doesn't
// belong in the generic push service.

// Exported because email needs to reach exactly the same people. Resolving the
// audience once and handing the ids to both channels is what keeps a
// course-wide notification from meaning two different things in two inboxes.
export async function courseMemberIds(
  courseId: string,
  excludeUserId?: string
): Promise<string[]> {
  const supabase = createAdminClient()

  let query = supabase
    .from('course_memberships')
    .select('member_id')
    .eq('course_id', courseId)
    .eq('status', 'active')

  if (excludeUserId) {
    query = query.neq('member_id', excludeUserId)
  }

  const { data: members } = await query
  return (members ?? []).map((m: { member_id: string }) => m.member_id)
}

export async function sendPushToCourse(
  courseId: string,
  payload: PushPayload,
  excludeUserId?: string
): Promise<SendResult> {
  const userIds = await courseMemberIds(courseId, excludeUserId)
  if (!userIds.length) return { sent: 0, failed: 0, cleaned: 0 }
  return sendToUsers(userIds, payload)
}

// ---- sendPushToAdmins ---------------------------------------
// Fetches all admin member IDs (is_admin = true), then dispatches.
// Used to alert admins about requests that need their attention.

export async function sendPushToAdmins(payload: PushPayload): Promise<SendResult> {
  const supabase = createAdminClient()

  const { data: admins } = await supabase
    .from('members')
    .select('id')
    .eq('is_admin', true)

  if (!admins?.length) return { sent: 0, failed: 0, cleaned: 0 }

  const userIds = admins.map((m: { id: string }) => m.id)
  return sendToUsers(userIds, payload)
}

// The members whose focus linkup subscriptions overlap with focusCategories.
// Falls back to every course member when the list is empty.
export async function focusMemberIds(
  courseId: string,
  focusCategories: string[],
  excludeUserId?: string
): Promise<string[]> {
  if (!focusCategories.length) return courseMemberIds(courseId, excludeUserId)

  const memberIds = await courseMemberIds(courseId, excludeUserId)
  if (!memberIds.length) return []

  const { data: subs } = await createAdminClient()
    .from('focus_linkup_subscriptions')
    .select('member_id, industry_focus, custom_label, status')
    .in('member_id', memberIds)

  return [...new Set(
    (subs ?? [])
      .filter((s: { industry_focus: string; custom_label: string | null; status: string }) => {
        if (focusCategories.includes(s.industry_focus) && s.status !== 'declined') return true
        if (s.custom_label && focusCategories.includes(s.custom_label) && s.status === 'approved') return true
        return false
      })
      .map((s: { member_id: string }) => s.member_id)
  )]
}

// Sends to course members whose focus linkup subscriptions overlap with
// focusCategories. Falls back to all course members when the list is empty.
export async function sendPushToFocusMembers(
  courseId: string,
  focusCategories: string[],
  payload: PushPayload,
  excludeUserId?: string
): Promise<SendResult> {
  const subscribedIds = await focusMemberIds(courseId, focusCategories, excludeUserId)
  if (!subscribedIds.length) return { sent: 0, failed: 0, cleaned: 0 }
  return sendToUsers(subscribedIds, payload)
}

// ---- Notification templates ---------------------------------
//
// One definition per notification, used by both channels. `title`, `body` and
// `url` are all push needs. Two fields exist only for the email and are
// ignored by push: `cta`, the wording on the button, and `subject`, the line
// the notification arrives under.
//
// `subject` is separate from `title` because they're read in different places.
// A push title sits beside the app's own name with the body directly under it,
// so "New reservation" is clear. The same words alone in an inbox, among mail
// from everyone else, are not — hence "Dana reserved a spot at your Aviara
// event". Say who and what; the heading inside still carries the short form.

export const NotificationTemplates = {
  newMember: (firstName: string, lastName: string, courseName: string, memberId?: string): PushPayload => {
    const first = titleCaseName(firstName)
    const full = titleCaseName(`${firstName} ${lastName}`)
    return {
      title: `New member: ${full}`,
      body:  `${first} has joined the ${courseName} community. Tap to view their profile.`,
      url:   memberId ? `/members/${memberId}` : '/members',
      tag:   'new-member',
      subject: `${full} has joined ${courseName}`,
      cta:   'View their profile',
    }
  },

  bookingAnnouncement: (firstName: string, date: string, time: string, memberId?: string): PushPayload => {
    const first = titleCaseName(firstName)
    return {
      title: `${first} is playing ${date}`,
      body:  `${first} booked a tee time at ${time}. Message them to join.`,
      url:   memberId ? `/members/${memberId}` : '/members',
      tag:   `booking-${date}`,
      subject: `${first} is playing on ${date}`,
      cta:   'See who else is playing',
    }
  },

  newMessage: (senderName: string, preview: string, conversationId: string): PushPayload => {
    // As a push this reads like a chat notification — the sender's name over
    // the message. As an email the same two lines become the heading and the
    // body, which is why the title is the name rather than "New message".
    const sender = titleCaseName(senderName)
    return {
      title: sender,
      body:  preview.length > 80 ? preview.slice(0, 80) + '…' : preview,
      url:   `/messages/${conversationId}`,
      tag:   `msg-${conversationId}`,
      subject: `${sender} sent you a message`,
      cta:   'Reply in LinkUp',
    }
  },

  focusLinkup: (title: string, date: string, weeksOut: number): PushPayload => ({
    title: `${weeksOut === 2 ? '2 weeks' : '1 week'} away: ${title}`,
    body:  `The ${title} is coming up on ${date}. Book your spot now.`,
    url:   '/more/focus-linkups',
    tag:   `focus-linkup-${weeksOut}w`,
    subject: `${title} is ${weeksOut === 2 ? 'two weeks' : 'one week'} away`,
    cta:   'Book your spot',
  }),

  // A new Curated Introduction (POST /api/admin/matching/[memberId]), sent to
  // both members of every match. No name and no reason, by design (client,
  // 2026-11-24): members judge each other from the profile, so the message
  // only says there's someone new and opens the queue. `count` covers an
  // admin sending several to one member at once. The `suggestion-` tag prefix
  // files it under introductions in the notification bell.
  curatedIntroduction: (count = 1): PushPayload => ({
    title: count > 1 ? `${count} new Curated Introductions` : 'New Curated Introduction',
    body:  count > 1
      ? `You have ${count} new matches in your Curated Introductions.`
      : 'You have a new match in your Curated Introductions.',
    url:   '/more/match-profile',
    tag:   'suggestion-new',
    subject: count > 1 ? `You have ${count} new Curated Introductions` : 'You have a new Curated Introduction match',
    cta:   count > 1 ? 'See your matches' : 'See your match',
  }),

  referralPartnerApproved: (percentage: number): PushPayload => ({
    title: 'You\'re now a referral partner',
    body:  `Your application was approved — you'll earn ${percentage}% commission on every referral who joins.`,
    url:   '/partner',
    tag:   'referral-partner-approved',
    subject: 'You\'re now a LinkUp referral partner',
    cta:   'Open your partner dashboard',
  }),

  referralListImported: (imported: number, total: number): PushPayload => ({
    title: 'Your referral list was imported',
    body:  imported === total
      ? `All ${total} referral${total !== 1 ? 's' : ''} are now attributed to you.`
      : `${imported} of ${total} referrals were added — open the list to see why the rest weren't.`,
    url:   '/partner/submissions',
    tag:   'referral-list-imported',
    subject: 'Your referral list has been imported',
    cta:   'View your submissions',
  }),

  referralListRejected: (reason: string): PushPayload => ({
    title: 'Referral list not imported',
    body:  reason,
    url:   '/partner/submissions',
    tag:   'referral-list-rejected',
    subject: 'Your referral list could not be imported',
    cta:   'View your submissions',
  }),

  // A credit payout is spendable immediately, so point the partner at the
  // wallet rather than at the payout history.
  referralCommissionPaid: (amount: number, method: PayoutMethod = 'credit'): PushPayload => {
    const formatted = amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' })
    const settled =
      method === 'credit' ? 'added to your credit balance — spend it on golf'
        : method === 'coupon' ? 'issued as a coupon'
        : 'paid'
    return {
      title: 'Commission paid',
      body:  `A referral commission payout of ${formatted} has been ${settled}.`,
      url:   method === 'credit' ? '/partner/credits' : '/partner/payments',
      tag:   'referral-commission-paid',
      subject: `Your ${formatted} referral commission has been paid`,
      cta:   method === 'credit' ? 'View your credit' : 'View your payment',
    }
  },

  referralPartnerRejected: (reason: string): PushPayload => ({
    title: 'Referral partner application',
    body:  `Your application wasn't approved this time. ${reason}`,
    url:   '/more/referral-partner',
    tag:   'referral-partner-rejected',
    subject: 'About your LinkUp referral partner application',
    cta:   'View details',
  }),

  referralJoined: (referredName: string): PushPayload => {
    const referred = titleCaseName(referredName)
    return {
      title: `${referred} has joined!`,
      body:  `Your referral ${referred} is now a member. Book your introductory round together.`,
      url:   '/more/referrals',
      tag:   'referral-joined',
      subject: `${referred} has joined LinkUp`,
      cta:   'View your referrals',
    }
  },

  /**
   * `images` are the post's own photos (announcementImages), which the email
   * shows under the body — a post about a tournament arrives looking like the
   * post rather than like a line of text about one. Push takes the first, which
   * is the only one it has room for.
   */
  announcementBroadcast: (
    title: string,
    body: string,
    type = 'admin_broadcast',
    announcementId?: string,
    images: string[] = [],
  ): PushPayload => ({
    title: title.length > 60 ? title.slice(0, 60) + '…' : title,
    body:  body.length > 150 ? body.slice(0, 150) + '…' : body,
    url:   announcementId ? `/more/announcements/${announcementId}` : '/more/announcements',
    tag:   `announcement-${type}`,
    subject: `LinkUp announcement: ${title.length > 60 ? title.slice(0, 60) + '…' : title}`,
    cta:   'Read the announcement',
    ...(images[0] ? { image: images[0], images } : {}),
  }),

  promotionAvailable: (partnerName: string, promoTitle: string, promotionId?: string): PushPayload => ({
    title: `New offer: ${promoTitle.length > 50 ? promoTitle.slice(0, 50) + '…' : promoTitle}`,
    body:  `${partnerName} has a new exclusive offer for LinkUp members.`,
    url:   promotionId ? `/more/promotions/${promotionId}` : '/more/promotions',
    tag:   `promotion-${partnerName.toLowerCase().replace(/\s+/g, '-').slice(0, 20)}`,
    subject: `A new offer from ${partnerName}`,
    cta:   'See the offer',
  }),

  memberActivated: (firstName: string): PushPayload => ({
    title: `Welcome to LinkUp Golf, ${titleCaseName(firstName)}!`,
    body:  'Your membership is now active. Explore the community, book a tee time, and connect with members.',
    url:   '/book',
    tag:   'member-activated',
    subject: `Welcome to LinkUp Golf, ${titleCaseName(firstName)}`,
    cta:   'Open LinkUp',
  }),

  // An added player's invitation to a round. Names the round and says who's
  // paying, and opens the invitation screen where they accept or decline.
  bookingInvite: (
    bookerFirstName: string,
    eventName: string,
    date: string,
    time: string,
    paidByBooker: boolean,
    bookingId: string,
  ): PushPayload => ({
    title: `${titleCaseName(bookerFirstName)} invited you to play`,
    body:  `${eventName} on ${date} at ${time}. ${paidByBooker ? `${titleCaseName(bookerFirstName)} is paying for your round.` : "You'll pay for your own round."} Accept or decline your invitation.`,
    url:   `/book/invitations/${bookingId}`,
    tag:   `booking-invite-${bookingId}`,
    subject: `${titleCaseName(bookerFirstName)} invited you to ${eventName} on ${date}`,
    cta:   'Respond to invitation',
  }),

  // The booker hears each player's answer.
  bookingInviteAccepted: (playerName: string, eventName: string, date: string): PushPayload => ({
    title: `${playerName} is in`,
    body:  `${playerName} accepted your invitation to ${eventName} on ${date}.`,
    url:   '/book',
    tag:   'booking-invite-response',
    subject: `${playerName} accepted your invitation to ${eventName}`,
    cta:   'View the tee time',
  }),

  // Nobody answered before the cutoff, so the seat was released.
  bookingInviteExpired: (playerName: string, eventName: string, date: string): PushPayload => ({
    title: `${playerName} didn't respond`,
    body:  `${playerName}'s invitation to ${eventName} on ${date} expired without an answer. Their spot has been released.`,
    url:   '/book',
    tag:   'booking-invite-response',
    subject: `${playerName}'s invitation to ${eventName} expired`,
    cta:   'View the tee time',
  }),

  bookingInviteDeclined: (playerName: string, eventName: string, date: string): PushPayload => ({
    title: `${playerName} can't make it`,
    body:  `${playerName} declined your invitation to ${eventName} on ${date}. Their spot has been released.`,
    url:   '/book',
    tag:   'booking-invite-response',
    subject: `${playerName} declined your invitation to ${eventName}`,
    cta:   'View the tee time',
  }),

  // An admin made a booking on this member's behalf — it's on their account,
  // and this is how they find out.
  bookingMadeForYou: (courseName: string, date: string, time: string): PushPayload => ({
    title: "You're booked in",
    body:  `The LinkUp team booked you a tee time at ${courseName} on ${date} at ${time}. Check My Bookings for details.`,
    url:   '/book',
    tag:   'booking-made-for-you',
    subject: `You're booked in at ${courseName} on ${date}`,
    cta:   'View the tee time',
  }),

  // The booker's own confirmation, emailed when they book. GHL used to send
  // this from the calendar appointment, and its template arrived with the
  // venue, date and tee time blank. Here they come from the booking itself, so
  // they can't. `players` is everyone on the tee time, booker first.
  // ---- Community calendar events (src/lib/events/*) -----------------------
  // Greg (2026-11-28): a member joining a grey event is told, by email and
  // push, that it's tentative and free to cancel; they hear again when it's
  // confirmed, with any change to date, time or price called out.

  eventJoined: (courseName: string, date: string, time: string, confirmed: boolean): PushPayload => ({
    title: confirmed ? "You're in" : "You're in, tentatively",
    body: confirmed
      ? `You're playing at ${courseName} on ${date} at ${time}. You'll pay at the club on the day.`
      : `You've joined the event at ${courseName} on ${date} at ${time}. It isn't confirmed with the course yet, so it's tentative: the tee time may change, and you can cancel free until it's confirmed. We'll tell you when it is.`,
    url: '/calendar',
    tag: 'event-joined',
    subject: confirmed
      ? `You're in: ${courseName}, ${date} at ${time}`
      : `Tentative: ${courseName}, ${date} at ${time}`,
    cta: 'Open the calendar',
    emailNote: CONTACT_LIST_NOTICE,
  }),

  // Late requests (Greg, 2026-11-29): a slot taken less than 72 hours out is
  // held until an admin has checked with the club. The member's body is
  // Greg's wording (LATE_REQUEST_MESSAGE in src/lib/events/rules.ts).
  eventLateRequest: (courseName: string, date: string, time: string, message: string): PushPayload => ({
    title: 'Booking received: tentative',
    body: `${courseName}, ${date} at ${time}. ${message}`,
    url: '/calendar',
    tag: 'event-late-request',
    subject: `Tentative: ${courseName}, ${date} at ${time}`,
    cta: 'Open the calendar',
    emailNote: CONTACT_LIST_NOTICE,
  }),

  eventLateRequestForAdmins: (memberName: string, courseName: string, date: string, time: string): PushPayload => ({
    title: 'Late booking to confirm',
    body: `${memberName} joined ${courseName} on ${date} at ${time}, less than 72 hours out. Check with the club, then confirm or cancel it on Admin → Calendar → Edit → Players.`,
    url: '/admin/calendar',
    // One per request: a shared tag would leave only the newest on the phone.
    tag: `event-late-request-admin:${memberName}:${date}:${time}`,
    subject: `To confirm: ${memberName}, ${courseName} ${date} at ${time}`,
    cta: 'Open Admin → Calendar',
  }),

  // A player signed up with details missing from the day-after contact list
  // (Greg, 2026-12-02), so an admin can add them first. Name, title,
  // organization and LinkedIn come from GHL, where they're edited.
  playerContactMissingForAdmins: (memberName: string, courseName: string, date: string, missing: string[]): PushPayload => ({
    title: 'Contact details missing',
    body: `${memberName} signed up for ${courseName} on ${date} with no ${listNames(missing)}. Please add them in GHL before the day after the round, when everyone who played is sent the contact list; anything still missing is left blank.`,
    url: '/admin/members',
    tag: `player-contact-missing:${memberName}:${date}`,
    subject: `Missing contact details: ${memberName}, ${courseName} ${date}`,
    cta: 'Open Admin → Members',
  }),

  // A slot was taken or given up, so the club's tee sheet has to change. The
  // whole list of players goes with it, to check the tee sheet against.
  // hostName is set where the event's host books the club themselves (anywhere
  // but a synced venue): they get eventRosterChangedForHost, and this copy
  // says so rather than asking the admin to make the entry.
  eventRosterChangedForAdmins: (
    change: 'joined' | 'cancelled',
    d: {
      memberName: string
      guestNames: string[]
      courseName: string
      date: string
      time: string
      players: string[]
      slots: number
      /** The sign-up's id: each change keeps its own notification on the phone. */
      key: string
      hostName?: string | null
      /** A synced venue (Aviara), whose tee sheet LinkUp keeps (Admin → Tee Sheet). */
      atSyncedVenue?: boolean
      /** The sync is entering changes itself, so nobody is asked to. */
      autoEntered?: boolean
    },
  ): PushPayload => {
    const joined = change === 'joined'
    const who = listNames([d.memberName, ...d.guestNames.map(g => `${g} (guest)`)])
    const playing = playingLine(d.players, d.slots)
    // Worded like a booking, not a chore: "Tee sheet: add ..." got overlooked.
    const tail = {
      title: `${joined ? 'New booking' : 'Cancelled'}: ${d.memberName}`,
      subject: `${joined ? 'NEW BOOKING' : 'CANCELLED'}: ${d.memberName}, ${d.courseName}, ${d.date} at ${d.time}`,
      url: d.atSyncedVenue ? '/admin/tee-sheet' : '/admin/calendar',
      tag: `event-roster-${change}:${d.key}`,
      cta: d.atSyncedVenue ? 'Open Admin → Tee Sheet' : 'Open Admin → Calendar',
    }
    if (d.hostName || d.autoEntered) {
      return {
        body: `${who} ${joined ? 'signed up for' : 'cancelled'} ${d.courseName} on ${d.date} at ${d.time}. ${d.hostName ? `${d.hostName} is hosting and has been told.` : `The next sync will ${joined ? 'add them to' : 'take them off'} the tee sheet.`} ${playing}`,
        ...tail,
      }
    }
    return {
      body: [
        joined
          ? `Add ${who} to the tee sheet at ${d.courseName} on ${d.date} at ${d.time}. They just signed up.`
          : `Take ${who} off the tee sheet at ${d.courseName} on ${d.date} at ${d.time}. They just cancelled.`,
        playing,
      ].join(' '),
      ...tail,
    }
  },

  // The host of an event away from a synced venue: they make the booking
  // with the club themselves (Greg, 2026-11-29). 'pending' is a late request,
  // held until LinkUp confirms it.
  eventRosterChangedForHost: (
    change: 'joined' | 'cancelled' | 'pending',
    d: {
      memberName: string
      guestNames: string[]
      courseName: string
      date: string
      time: string
      players: string[]
      slots: number
      key: string
    },
  ): PushPayload => {
    const who = listNames([d.memberName, ...d.guestNames.map(g => `${g} (guest)`)])
    const round = `${d.courseName} on ${d.date} at ${d.time}`
    const says = {
      joined: {
        title: `${d.memberName} joined your event`,
        line: `${who} signed up for your event at ${round}. Please add them to your booking with the club.`,
        subject: `${d.memberName} joined your event at ${d.courseName}, ${d.date}`,
      },
      cancelled: {
        title: `${d.memberName} is off your event`,
        line: `${who} is no longer playing in your event at ${round}. Please take them off your booking with the club.`,
        subject: `${d.memberName} is off your event at ${d.courseName}, ${d.date}`,
      },
      pending: {
        title: `${d.memberName} asked to join your event`,
        line: `${who} asked to join your event at ${round}, less than 72 hours out. It's tentative: we'll tell you when it's confirmed or cancelled.`,
        subject: `Tentative: ${d.memberName} asked to join your event at ${d.courseName}, ${d.date}`,
      },
    }[change]
    return {
      title: says.title,
      body: `${says.line} ${playingLine(d.players, d.slots)}`,
      url: '/calendar',
      tag: `event-roster-host-${change}:${d.key}`,
      subject: says.subject,
      cta: 'Open the calendar',
    }
  },

  // ---- A synced venue's tee sheet sync (src/lib/tee-sheet) ---------------
  // Only what needs somebody: a sync that worked says nothing.

  teeSheetNeedsYou: (lines: string[]): PushPayload => {
    const shown = lines.slice(0, 12)
    const more = lines.length - shown.length
    const count = `${lines.length} tee sheet ${lines.length === 1 ? 'item needs' : 'items need'} you`
    return {
      title: count,
      body: `${shown.join(' ')}${more > 0 ? ` And ${more} more.` : ''}`,
      url: '/admin/tee-sheet',
      tag: 'tee-sheet-needs-you',
      subject: `Tee sheet: ${lines.length} to look at`,
      cta: 'Open Admin → Tee Sheet',
    }
  },

  // The extension's daily booking at the synced club: what it booked, what it
  // couldn't, and what happened on the calendar. One line each.
  teeTimesBookedForAdmins: (booked: number, lines: string[]): PushPayload => ({
    title: booked ? `Booked ${booked} Aviara tee time${booked === 1 ? '' : 's'}` : 'No Aviara tee time booked',
    body: lines.slice(0, 15).join(' '),
    url: '/admin/calendar',
    tag: 'tee-times-booked',
    subject: booked ? `Aviara: ${booked} new tee time${booked === 1 ? '' : 's'} booked ahead` : 'Aviara: no tee time could be booked ahead',
    cta: 'Open Admin → Calendar',
  }),

  // Reservations on the club's sheet the calendar had no event for, added.
  teeSheetEventsAddedForAdmins: (added: number, lines: string[]): PushPayload => ({
    title: `${added} Aviara round${added === 1 ? '' : 's'} added to the calendar`,
    body: lines.slice(0, 15).join(' '),
    url: '/admin/calendar',
    tag: 'tee-sheet-events-added',
    subject: `Aviara: ${added} reservation${added === 1 ? '' : 's'} put on the LinkUp calendar`,
    cta: 'Open Admin → Calendar',
  }),

  teeSheetSyncFailed: (why: string): PushPayload => ({
    title: 'Tee sheet sync failed',
    body: `${why} Until it runs, sign-ups and cancellations aren't reaching the club's tee sheet.`,
    url: '/admin/tee-sheet',
    tag: 'tee-sheet-sync-failed',
    subject: 'The tee sheet sync failed',
    cta: 'Open Admin → Tee Sheet',
  }),

  teeSheetOverdue: (hours: number | null, why: string | null): PushPayload => ({
    title: 'Tee sheet sync has not run',
    body: [
      hours === null ? 'The tee sheet sync has never finished.' : `The last tee sheet sync was ${hours} hours ago.`,
      why ?? 'Check that your computer is on and Chrome is open on a tab signed in to the Aviara portal.',
      "Until it runs, sign-ups and cancellations aren't reaching the club's tee sheet.",
    ].join(' '),
    url: '/admin/tee-sheet',
    tag: 'tee-sheet-overdue',
    subject: 'The tee sheet sync has not run',
    cta: 'Open Admin → Tee Sheet',
  }),

  // Whether syncs are running couldn't be read, which isn't the same as fine.
  teeSheetCheckFailed: (): PushPayload => ({
    title: 'Tee sheet check failed',
    body: "The app could not check on the tee sheet sync. Please compare Admin → Calendar with the club's tee sheet yourself until this is fixed.",
    url: '/admin/tee-sheet',
    tag: 'tee-sheet-check-failed',
    subject: 'The tee sheet sync could not be checked',
    cta: 'Open Admin → Tee Sheet',
  }),

  // Guests past the limit (src/lib/events/guests.ts): the slot
  // is held until the host or an admin answers.
  eventGuestsRequested: (guests: string[], courseName: string, date: string, time: string): PushPayload => ({
    title: `Your guest${guests.length === 1 ? ' is' : 's are'} tentative`,
    body: `${listNames(guests)} ${guests.length === 1 ? 'needs' : 'need'} the host's or LinkUp's approval to play at ${courseName} on ${date} at ${time}. We'll tell you as soon as there's an answer. Your own sign-up isn't affected.`,
    url: '/calendar',
    tag: `event-guests-requested:${date}:${time}`,
    subject: `Guest request: ${courseName}, ${date} at ${time}`,
    cta: 'Open the calendar',
  }),

  eventGuestsToApprove: (memberName: string, guests: string[], courseName: string, date: string, time: string, key: string, forHost: boolean, note = ''): PushPayload => ({
    title: `Guest${guests.length === 1 ? '' : 's'} to approve`,
    body: `${memberName} asked to bring ${listNames(guests)} to ${courseName} on ${date} at ${time}. That's past the guest limit, so it's tentative.${note ? ` They wrote: "${note}".` : ''} Approve or decline it on ${forHost ? 'Host → My Events' : 'Admin → Calendar'}.`,
    url: forHost ? '/host/events' : '/admin/calendar',
    tag: `event-guests-to-approve:${key}`,
    subject: `To approve: ${memberName}'s guest${guests.length === 1 ? '' : 's'}, ${courseName} ${date} at ${time}`,
    cta: forHost ? 'Open My Events' : 'Open Admin → Calendar',
  }),

  eventGuestsAnswered: (decision: 'confirm' | 'decline', guests: string[], courseName: string, date: string, time: string): PushPayload => {
    const round = `${courseName} on ${date} at ${time}`
    const who = listNames(guests)
    const yes = decision === 'confirm'
    const heading = `Guest${guests.length === 1 ? '' : 's'} ${yes ? 'approved' : 'not approved'}`
    return {
      title: heading,
      body: yes
        ? `${who} can join you at ${round}.`
        : `${who} can't join you at ${round}. Your own sign-up hasn't changed.`,
      url: '/calendar',
      tag: `event-guests-answered:${date}:${time}`,
      subject: `${heading}: ${courseName}, ${date} at ${time}`,
      cta: 'Open the calendar',
    }
  },

  eventRequestConfirmed: (courseName: string, date: string, time: string): PushPayload => ({
    title: 'Your booking is confirmed',
    body: `You're playing at ${courseName} on ${date} at ${time}. You'll pay at the club on the day.`,
    url: '/calendar',
    tag: 'event-request-confirmed',
    subject: `Confirmed: ${courseName}, ${date} at ${time}`,
    cta: 'Open the calendar',
    emailNote: CONTACT_LIST_NOTICE,
  }),

  eventRequestDeclined: (courseName: string, date: string, time: string): PushPayload => ({
    title: 'Booking cancelled',
    body: `We couldn't confirm your booking at ${courseName} on ${date} at ${time}, so it has been cancelled. Nothing is owed. Have a look at the calendar for another round.`,
    url: '/calendar',
    tag: 'event-request-declined',
    subject: `Not confirmed: ${courseName}, ${date} at ${time}`,
    cta: 'Find another round',
  }),

  // Push only (no email): src/lib/events/announce.ts has the words and why.
  eventsPosted: (words: { title: string; body: string }, eventId: string): PushPayload => ({
    ...words,
    url: '/calendar',
    tag: `event-posted-${eventId}`,
  }),

  eventConfirmed: (courseName: string, date: string, time: string, changes: string[]): PushPayload => ({
    title: 'Your round is confirmed',
    body: [
      `${courseName} has confirmed your round on ${date} at ${time}.`,
      ...changes,
      changes.length ? "If this doesn't work for you, you can cancel free in the calendar." : '',
      "You'll pay at the club on the day.",
    ].filter(Boolean).join(' '),
    url: '/calendar',
    tag: 'event-confirmed',
    subject: `Confirmed: ${courseName}, ${date} at ${time}`,
    cta: 'Open the calendar',
  }),

  eventChanged: (courseName: string, date: string, time: string, changes: string[]): PushPayload => ({
    title: 'Your round has changed',
    body: [
      `Your round at ${courseName} has changed.`,
      ...changes,
      `It's now ${date} at ${time}.`,
      "If this doesn't work for you, you can cancel free in the calendar.",
    ].join(' '),
    url: '/calendar',
    tag: 'event-changed',
    subject: `Changed: ${courseName}, now ${date} at ${time}`,
    cta: 'Open the calendar',
  }),

  eventCancelled: (courseName: string, date: string, time: string): PushPayload => ({
    title: 'Round cancelled',
    body: `The round at ${courseName} on ${date} at ${time} has been cancelled. Nothing is owed. Have a look at the calendar for another one.`,
    url: '/calendar',
    tag: 'event-cancelled',
    subject: `Cancelled: ${courseName}, ${date} at ${time}`,
    cta: 'Find another round',
  }),

  eventSlotOpen: (courseName: string, date: string, time: string, open: number): PushPayload => ({
    title: open === 1 ? 'A slot opened up' : `${open} slots opened up`,
    body: `A place opened in the round you're waiting for at ${courseName} on ${date} at ${time}. Everyone on the waitlist has been told at once; the first to take it gets it.`,
    url: '/calendar',
    tag: 'event-slot-open',
    subject: `A slot opened: ${courseName}, ${date} at ${time}`,
    cta: 'Take the slot',
  }),

  // Admins confirm on Admin → Calendar; a Host on their own screen.
  eventUnconfirmed: (courseName: string, date: string, time: string, daysAway: number, signedUp: number, forHost = false): PushPayload => ({
    title: 'Round not confirmed yet',
    body: `Your event at ${courseName} on ${date} at ${time} is ${daysAway === 0 ? 'today' : `${daysAway} day${daysAway === 1 ? '' : 's'} away`} and still isn't confirmed with the course. ${signedUp} signed up. Confirm it with the course, then tick Confirmed with course in the calendar.`,
    url: forHost ? '/host/events' : '/admin/calendar',
    tag: 'event-unconfirmed',
    subject: `Not confirmed yet: ${courseName}, ${date} at ${time}`,
    cta: 'Open the calendar',
  }),

  bookingConfirmed: (
    courseName: string,
    date: string,
    time: string,
    details: { players: string[]; address?: string | null; payAtClub: boolean },
  ): PushPayload => ({
    title: "You're booked in",
    body: [
      `Your tee time at ${courseName} on ${date} at ${time} is booked.`,
      details.players.length > 1 ? `Players: ${listNames(details.players)}.` : '',
      details.address ? `Address: ${details.address}.` : '',
      details.payAtClub
        ? "You'll pay at the club on the day."
        : 'Payment is due to secure your spot.',
    ].filter(Boolean).join(' '),
    url:   MY_BOOKINGS_PATH,
    tag:   'booking-confirmed',
    subject: `Booking confirmed: ${courseName}, ${date} at ${time}`,
    cta:   'View my booking',
    emailNote: CONTACT_LIST_NOTICE,
  }),

  // Admins hear about every new booking — the email GHL used to send them,
  // with the details it left out.
  bookingCreatedForAdmins: (
    bookerName: string,
    courseName: string,
    date: string,
    time: string,
    details: { players: string[]; payAtClub: boolean; bookedByAdmin: boolean },
  ): PushPayload => {
    const booker = titleCaseName(bookerName)
    const count = details.players.length
    return {
      title: `New booking at ${courseName}`,
      body: [
        details.bookedByAdmin
          ? `An admin booked ${booker} at ${courseName} on ${date} at ${time}.`
          : `${booker} booked ${courseName} on ${date} at ${time}.`,
        `${count} ${count === 1 ? 'player' : 'players'}: ${listNames(details.players)}.`,
        details.payAtClub ? 'Paying at club.' : 'Payment due on the app.',
      ].join(' '),
      url:   '/admin/bookings',
      tag:   'booking-created-admin',
      subject: `New booking: ${booker} at ${courseName}, ${date} at ${time}`,
      cta:   'Open bookings',
    }
  },

  // An admin moved a round to another day or tee time — every player on it
  // hears, since the old date is the one already in their calendar.
  bookingMoved: (courseName: string, date: string, time: string): PushPayload => ({
    title: 'Your tee time has moved',
    body:  `Your round at ${courseName} is now on ${date} at ${time}. Check My Bookings for details.`,
    url:   '/book',
    tag:   'booking-moved',
    subject: `Your round at ${courseName} has moved to ${date}`,
    cta:   'View the tee time',
  }),

  bookingPaymentReady: (date: string, time: string): PushPayload => ({
    title: 'Your tee time is confirmed — pay now',
    body:  `Your booking on ${date} at ${time} is ready for payment. Tap to complete your booking.`,
    url:   '/book',
    tag:   'payment-ready',
    subject: `Your tee time on ${date} is ready for payment`,
    cta:   'Pay for your round',
  }),

  // Sent once a round has finished, by the booking-surveys cron. Opens My
  // bookings, where the finished round carries its "Rate round" button.
  roundSurvey: (courseName: string, bookingId: string): PushPayload => ({
    title: 'How was your round?',
    body:  `Rate your round at ${courseName} — it only takes a moment.`,
    url:   MY_BOOKINGS_PATH,
    tag:   `booking-survey-${bookingId}`,
    subject: `How was your round at ${courseName}?`,
    cta:   'Rate your round',
  }),

  groupChatInvite: (inviterFirstName: string, groupName: string, conversationId: string): PushPayload => ({
    title: `${titleCaseName(inviterFirstName)} invited you to a group`,
    body:  `You've been invited to join "${groupName}". Tap to accept or decline.`,
    url:   `/messages/${conversationId}`,
    tag:   `group-invite-${conversationId}`,
    subject: `${titleCaseName(inviterFirstName)} invited you to "${groupName}" on LinkUp`,
    cta:   'Accept or decline',
  }),

  memberEventRejected: (eventTitle: string, reason: string): PushPayload => ({
    title: 'Event submission not approved',
    body:  `Your event "${eventTitle}" wasn't approved. Reason: ${reason}`,
    url:   '/more/events',
    tag:   'member-event-rejected',
    subject: `About your event "${eventTitle}"`,
    cta:   'View your events',
  }),

  // ---- Hosts ------------------------------------------------
  hostedEventPublished: (courseName: string, date: string): PushPayload => ({
    title: 'Your event is live',
    body:  `Your event at ${courseName} on ${date} is now open for members to reserve spots.`,
    url:   '/host/rounds',
    tag:   'hosted-event-created',
    subject: `Your ${courseName} event on ${date} is live`,
    cta:   'View the round',
  }),

  // A host asked for a club that isn't on LinkUp yet (Add a club, or Become a
  // Host). Nothing else says there's one to set up.
  // Every host, when members join (src/lib/hosts/restrictions.ts): restrict
  // them from your events or not. Answering nothing leaves them unrestricted.
  hostReviewOfNewMembers: (lines: string[], firstMemberId: string): PushPayload => {
    const shown = lines.slice(0, 10)
    const more = lines.length - shown.length
    const list = shown.join('; ') + (more > 0 ? `; and ${more} more` : '')
    return {
      title: lines.length === 1 ? 'New member' : `${lines.length} new members`,
      body:  `New to LinkUp: ${list}. If any of them compete with you, you can keep them out of your events. They won't be told. Nothing changes if you leave them be.`,
      url:   `/host/members?review=${firstMemberId}`,
      tag:   `host-member-review-${firstMemberId}`,
      subject: lines.length === 1 ? `New LinkUp member: ${shown[0]}` : `${lines.length} new LinkUp members`,
      cta:   'Review in the app',
    }
  },

  // ---- Host assessments (src/lib/hosts/assessment.ts, Greg 2026-12-20) ----

  // To admins, once per host, when they have nothing posted more than 30 days out.
  hostsToAssessForAdmins: (names: string[]): PushPayload => {
    const shown = names.slice(0, 10)
    const more = names.length - shown.length
    const one = names.length === 1
    return {
      title: one ? `Host to assess: ${shown[0]}` : `${names.length} hosts to assess`,
      body:  `No event on the calendar more than 30 days ahead: ${shown.join(', ')}${more > 0 ? `, and ${more} more` : ''}. Continue or revoke ${one ? 'their' : 'each one’s'} host status.`,
      url:   '/admin/hosts?tab=assessments',
      tag:   'host-assessment',
      cta:   'Open assessments',
    }
  },

  // To a host whose status an admin revoked. `accessUntil` ('YYYY-MM-DD') is
  // their last day as a member when hosting was their only membership; null
  // when they have one of their own, which simply carries on.
  hostStatusRevoked: (firstName: string, ownMembership: boolean, accessUntil: string | null): PushPayload => ({
    title: 'Your LinkUp host status has ended',
    body:  `${firstName ? `${titleCaseName(firstName)}, thank you` : 'Thank you'} for being a LinkUp host. Because there haven’t been enough events posted recently, you are no longer a host. We’d love for you to continue as a regular member. `
      + (ownMembership
        ? 'Your membership carries on, and you can keep joining events. If your membership payments were paused while you were a host, they’ll resume on your next billing date.'
        : `${accessUntil ? `Your member access continues through ${formatDay(accessUntil)}. ` : ''}Hosting included a free membership, so please join as a member to keep signing up for events and meeting the community.`),
    url:   ownMembership ? '/calendar' : MEMBERSHIP_CHECKOUT_URL,
    tag:   'host-status',
    subject: 'Your LinkUp host status, and staying on as a member',
    cta:   ownMembership ? 'See the calendar' : 'Become a member',
  }),

  venueProposedForAdmins: (hostName: string, courseName: string): PushPayload => ({
    title: 'A host asked for a new club',
    body:  `${titleCaseName(hostName)} wants to host at ${courseName}, which isn't on LinkUp yet. Set it up under Courses and approve it; they're told when it's live.`,
    url:   '/admin/golf-events',
    tag:   'venue-proposed',
    subject: `${titleCaseName(hostName)} asked for a new club: ${courseName}`,
    cta:   'Set it up',
  }),

  // Sent to the host when an admin publishes their event. Until this lands the
  // event exists but no member can see it, so this is the one that matters.
  hostedEventApproved: (courseName: string, date: string): PushPayload => ({
    title: 'Your event is live',
    body:  `Your ${courseName} event on ${date} has been approved — members can reserve a spot now.`,
    url:   '/host/rounds',
    tag:   'hosted-event-approved',
    subject: `Your ${courseName} event on ${date} is live`,
    cta:   'View your round',
  }),

  // Sent to the host who proposed a venue when an admin approves it, and only
  // when nothing else already told them. A host with rounds there hears about
  // the rounds instead — "your Sept 10 round is live" says everything this does
  // and more, and two pushes for one approval is one too many.
  venueApproved: (courseName: string): PushPayload => ({
    title: 'Your venue is live',
    body:  `${courseName} is set up on LinkUp — you can post events there now.`,
    url:   '/host/events',
    tag:   'venue-approved',
    subject: `${courseName} is live on LinkUp`,
    cta:   'Post an event',
  }),

  // Sent when a venue goes live but some of the dates the host asked for can't
  // go with it. They picked those dates before the venue had a calendar to ask,
  // so this is the first moment anyone could know — and it needs the host to
  // pick again, which is why it says so rather than going quiet.
  hostedEventDatesHeld: (courseName: string, count: number): PushPayload => ({
    title: count === 1 ? 'One date needs changing' : `${count} dates need changing`,
    body:  count === 1
      ? `${courseName} is live, but the date you asked for has nothing open. Post an event on another date.`
      : `${courseName} is live, but ${count} of the dates you asked for have nothing open. Post events on other dates.`,
    url:   '/host/events',
    tag:   'hosted-event-dates-held',
    subject: `${count === 1 ? 'A date' : `${count} dates`} at ${courseName} need changing`,
    cta:   'Post an event',
  }),

  // Sent to the host when an admin takes their event down. It's cancelled,
  // not parked — so the host's route back is a new event, not a republish.
  hostedEventRejected: (courseName: string, date: string, reason: string): PushPayload => ({
    title: 'Your event was taken down',
    body:  `Your ${courseName} event on ${date} was taken down and anyone who reserved has been released. ${reason}`,
    url:   '/host/rounds',
    tag:   'hosted-event-rejected',
    subject: `Your ${courseName} event on ${date} was taken down`,
    cta:   'View details',
  }),

  hostedEventJoined: (memberName: string, courseName: string, date: string): PushPayload => ({
    title: 'New reservation',
    body:  `${titleCaseName(memberName)} reserved a spot at your ${courseName} event on ${date}.`,
    url:   '/host/rounds',
    tag:   'hosted-event-joined',
    subject: `${titleCaseName(memberName)} reserved a spot at your ${courseName} event`,
    cta:   'View your event',
  }),

  // Sent to the host 20 minutes after their round tees off, by the
  // hosted-event-proof-reminders cron — the group has gone off and the host is
  // still at the club with the phone that would take the photo.
  hostedEventProofReminder: (courseName: string, date: string, eventId: string): PushPayload => ({
    title: 'Upload your round photo',
    body:  `Your ${courseName} round on ${date} is under way — upload a photo of the group as proof to earn your host credit.`,
    url:   '/host/rounds',
    tag:   `hosted-event-proof-reminder-${eventId}`,
    subject: `Upload proof for your ${courseName} round`,
    cta:   'Upload your proof',
  }),

  hostedEventProofSubmitted: (hostName: string, courseName: string, date: string): PushPayload => ({
    title: 'Event proof submitted',
    body:  `${titleCaseName(hostName)} uploaded proof for their ${courseName} event on ${date}. Review it to approve credits.`,
    url:   '/admin/hosts',
    tag:   'hosted-event-proof',
    subject: `${titleCaseName(hostName)} submitted proof for ${courseName}`,
    cta:   'Review the proof',
  }),

  hostCreditApproved: (amount: number): PushPayload => ({
    title: 'Credits awarded',
    body:  `${amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' })} in host credits has been added to your balance.`,
    url:   '/host/credits',
    tag:   'host-credit-approved',
    subject: `${amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' })} in host credits has been added`,
    cta:   'View your credit',
  }),

  hostCreditRejected: (reason: string): PushPayload => ({
    title: 'Event credits not approved',
    body:  `Your event's credits weren't approved. ${reason} You can upload new proof.`,
    url:   '/host/rounds',
    tag:   'host-credit-rejected',
    subject: 'About the credits for your LinkUp event',
    cta:   'View details',
  }),

  // Credit is redeemed toward golf — the membership option went when redeeming
  // came to require a membership, so there's no longer a "which" to state.
  // The 'host-credit' tag prefix is what types these in the notification log
  // (see TAG_TYPE_MAP) — keep it even though credit is no longer host-only.
  creditRedeemed: (amount: number): PushPayload => ({
    title: 'Credits redeemed',
    body:  `You redeemed ${amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' })} in credits toward golf.`,
    url:   '/host/credits',
    tag:   'host-credit-redeemed',
    subject: `You redeemed ${amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' })} in LinkUp credits`,
    cta:   'View your wallet',
  }),

  // A code is the whole point of issuing one, so it goes in the notification
  // body: the member can copy it from here without reopening the app.
  creditCouponIssued: (amount: number, code: string): PushPayload => ({
    title: 'Your credit code is ready',
    body:  `${code} — ${amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' })} off at checkout.`,
    url:   '/host/credits',
    tag:   'host-credit-coupon',
    subject: `Your ${amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' })} LinkUp credit code`,
    cta:   'Get your code',
  }),

  // Sent to admins — a redemption isn't settled until someone puts it against a
  // round for them.
  creditRedemptionRequested: (name: string, amount: number): PushPayload => ({
    title: 'Credit redemption to settle',
    body:  `${titleCaseName(name)} redeemed ${amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' })} toward golf.`,
    url:   '/admin/hosts',
    tag:   'host-credit-redemption',
    subject: `${titleCaseName(name)} redeemed ${amount.toLocaleString('en-US', { style: 'currency', currency: 'USD' })} in credits`,
    cta:   'Review the request',
  }),

  // Sent to members who had reserved a spot when the host cancels the event.
  hostedEventCancelled: (courseName: string, date: string, reason?: string): PushPayload => ({
    title: 'A hosted event was cancelled',
    body:  `The ${courseName} event on ${date} has been cancelled.${reason ? ` ${reason}` : ''} Your spot has been released.`,
    url:   '/book',
    tag:   'hosted-event-cancelled',
    subject: `The ${courseName} event on ${date} was cancelled`,
    cta:   'Find another round',
  }),

  // Sent to members who had reserved a spot when the host changes event details.
  hostedEventUpdated: (courseName: string, date: string): PushPayload => ({
    title: 'A hosted event was updated',
    body:  `Details changed for the ${courseName} event on ${date}. Open it to see the latest.`,
    url:   '/book',
    tag:   'hosted-event-updated',
    subject: `The ${courseName} event on ${date} has changed`,
    cta:   'See what changed',
  }),

  // Sent to the host when a member releases their spot.
  hostedEventMemberCancelled: (memberName: string, courseName: string, date: string): PushPayload => ({
    title: 'A spot opened up',
    body:  `${titleCaseName(memberName)} released their spot at your ${courseName} event on ${date}.`,
    url:   '/host/rounds',
    tag:   'hosted-event-joined',
    subject: `A spot opened up at your ${courseName} event on ${date}`,
    cta:   'View your event',
  }),

  // A late cancellation's invoice. `amount` arrives formatted. The link is
  // Stripe's invoice page, where the member pays and can download the PDF;
  // without one (Stripe couldn't be reached), Payments issues it on demand.
  cancellationFeeInvoice: (amount: string, eventName: string, date: string, invoiceUrl: string | null): PushPayload => ({
    title: 'Cancellation fee invoice',
    body:  invoiceUrl
      ? `Cancelling ${eventName} on ${date} carries a ${amount} fee. Your invoice is ready to pay.`
      : `Cancelling ${eventName} on ${date} carries a ${amount} fee. You can pay the invoice from Payments.`,
    url:   invoiceUrl ?? '/more/payments',
    tag:   'cancellation-fee',
    subject: `Invoice: ${amount} cancellation fee for ${eventName} on ${date}`,
    cta:   'View invoice',
  }),

  // The receipt, once Stripe says the invoice was paid.
  cancellationFeePaid: (amount: string, eventName: string, date: string): PushPayload => ({
    title: 'Payment received',
    body:  `Thank you. We received your ${amount} payment for cancelling ${eventName} on ${date}.`,
    url:   '/more/payments',
    tag:   'cancellation-fee',
    subject: `Payment received: ${amount} cancellation fee for ${eventName} on ${date}`,
    cta:   'View payments',
  }),

  // ---- The monthly membership (src/lib/billing/card.ts) ----
  // `path` carries a signed link, so it works for someone who can't sign in.
  membershipPaymentFailed: (amount: string, path: string): PushPayload => ({
    title: 'Your membership payment didn’t go through',
    body:  `We couldn’t charge your card ${amount} for your LinkUp Golf membership. Add a new card to keep your membership. You’ll see what will be charged before you save it.`,
    url:   path,
    tag:   'membership-payment',
    subject: 'Please update your card for LinkUp Golf',
    cta:   'Update card',
  }),

  // ---- External Outreach (src/lib/outreach/rules.ts) ----
  // `invoiceUrl` is Stripe's invoice page; without one (Stripe couldn't be
  // reached) the member is told the invoice will follow.

  externalOutreachInvoice: (invoiceUrl: string | null, renewal: boolean): PushPayload => ({
    title: renewal ? 'External Outreach renewed' : 'External Outreach is starting',
    body:  (renewal
      ? 'Thank you for renewing External Outreach. '
      : 'Thank you for starting External Outreach. We’ll be in touch about your Ideal Client Profile and outreach message. ')
      + (invoiceUrl
        ? 'Your $500 invoice for the next 30 days is ready and due in 7 days.'
        : 'Your $500 invoice for the next 30 days will follow shortly.'),
    url:   invoiceUrl ?? '/more/external-outreach',
    tag:   'external-outreach',
    subject: renewal ? 'Your External Outreach renewal invoice' : 'Your External Outreach invoice',
    cta:   invoiceUrl ? 'View invoice' : 'Open External Outreach',
  }),

  // Thirty days after a start or renewal. The page offers the three choices.
  externalOutreachRenewal: (firstName: string): PushPayload => ({
    title: 'Continue External Outreach?',
    body:  `${firstName ? `${titleCaseName(firstName)}, your` : 'Your'} 30 days of External Outreach are up. Would you like to end the service, renew it as is, or renew with changes to your Ideal Client Profile or outreach message? Open External Outreach to choose.`,
    url:   '/more/external-outreach',
    tag:   'external-outreach',
    subject: 'Your External Outreach month is up: end, renew, or renew with edits?',
    cta:   'Choose',
  }),

  externalOutreachPaid: (): PushPayload => ({
    title: 'Payment received',
    body:  'Thank you. We received your $500 payment for External Outreach.',
    url:   '/more/external-outreach',
    tag:   'external-outreach',
    subject: 'Payment received: External Outreach',
    cta:   'Open External Outreach',
  }),

  // To admins: someone started, renewed, ended, or asked to discuss.
  externalOutreachForAdmins: (memberName: string, what: string, icp: string): PushPayload => ({
    title: `External Outreach: ${titleCaseName(memberName)} ${what}`,
    body:  `${titleCaseName(memberName)} ${what}. ${icp}.`,
    url:   '/admin/matching/outreach',
    tag:   'external-outreach-admin',
    subject: `External Outreach: ${titleCaseName(memberName)} ${what}`,
    cta:   'Open the log',
  }),

  // ---- A partner's free month (src/lib/partners/trial.ts) ----
  // Email only: sent to the address she signed up with, before she has signed
  // in (no member row, no push subscription). `lastDay` is 'YYYY-MM-DD'.

  partnerTrialWelcome: (partner: string, firstName: string, lastDay: string): PushPayload => ({
    title: `Welcome to LinkUp Golf, ${firstName}`,
    body:  `Your free ${partner} month has started. Until ${formatDay(lastDay)} you can join events, meet the members and use everything in the app. Sign in with this email address: we’ll send you a code, no password needed.`,
    url:   '/login',
    tag:   'partner-trial',
    subject: `Your free ${partner} month with LinkUp Golf`,
    cta:   'Sign in',
  }),

  partnerTrialEnding: (partner: string, firstName: string, lastDay: string): PushPayload => ({
    title: `${firstName}, your free month ends ${formatDay(lastDay)}`,
    body:  `We hope you’ve enjoyed your ${partner} month with LinkUp Golf. Become a member to keep joining events and meeting the community after ${formatDay(lastDay)}.`,
    url:   MEMBERSHIP_CHECKOUT_URL,
    tag:   'partner-trial',
    subject: `Your free ${partner} month ends in 5 days`,
    cta:   'Become a member',
  }),

  partnerTrialEnded: (partner: string, firstName: string): PushPayload => ({
    title: `Thanks for playing with us, ${firstName}`,
    body:  `Your free ${partner} month with LinkUp Golf has ended. We’d love to have you back as a member: join to keep signing up for events and meeting the community.`,
    url:   MEMBERSHIP_CHECKOUT_URL,
    tag:   'partner-trial',
    subject: `Your free ${partner} month has ended`,
    cta:   'Become a member',
  }),
}
