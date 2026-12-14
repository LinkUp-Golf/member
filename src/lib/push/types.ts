// ============================================================
// Push notification — shared types
// Used by API routes, the service, the repository, and the hook.
// ============================================================

import type { CalendarEntry } from '@/lib/email/calendar'

// ---- Database row -------------------------------------------

export interface PushSubscriptionRow {
  id: string
  user_id: string | null
  endpoint: string
  p256dh: string
  auth: string
  created_at: string
  updated_at: string
}

// ---- Notification payload -----------------------------------

export interface NotificationAction {
  action: string
  title: string
  icon?: string
}

export interface PushPayload {
  title: string
  body: string
  /** Relative path to notification icon. Defaults to /icons/icon-192.png */
  icon?: string
  /** Relative path to badge icon shown in system tray */
  badge?: string
  /** Large image displayed inside the notification */
  image?: string
  /**
   * Every image the notification carries, in order, the first one included.
   * Ignored by push, which has room for exactly one — that's `image`, and it
   * should be the first of these.
   *
   * The email shows the first and says how many more there are, so this is the
   * whole set rather than the set it renders: an announcement posted with four
   * photos is one notification and four images, and how many of them belong in
   * an inbox is the email's decision (see mediaBlock in @/lib/email/template).
   */
  images?: string[]
  /** Deduplication tag — replaces an existing notification with the same tag */
  tag?: string
  /** URL to open when the notification is tapped. Put inside data.url */
  url?: string
  /**
   * Words on the email's button. Ignored by push, which has no button — a
   * pushed notification is tapped as a whole. Defaults to "Open in LinkUp".
   */
  cta?: string
  /**
   * The email's subject line. Ignored by push.
   *
   * Separate from `title` because the two are read in different places. A push
   * title is glanced at beside the app's own name and next to the body, so it
   * can be as short as a sender's name. A subject line sits in a list of
   * unrelated mail with nothing around it, and has to say who it's from and
   * what it concerns on its own. Falls back to `title`.
   */
  subject?: string
  /**
   * A small print line at the bottom of the email, under the button. Ignored
   * by push. The contact-list notice on booking confirmations.
   */
  emailNote?: string
  /**
   * The round this email is about, for the "Add to calendar" links under the
   * button (Google, Outlook, Office 365, Apple). Ignored by push. Set on the
   * booking confirmations and reminders; see src/lib/email/calendar.ts.
   */
  calendar?: CalendarEntry
  /** Custom key→value data passed through to the service worker */
  data?: Record<string, unknown>
  /** Up to 2 action buttons (Chrome/Android) */
  actions?: NotificationAction[]
  /** Keep notification visible until the user interacts */
  requireInteraction?: boolean
  /** Vibration pattern in ms: [vibrate, pause, vibrate, ...] */
  vibrate?: number[]
}

// ---- Send result --------------------------------------------

export interface SendResult {
  sent: number
  failed: number
  cleaned: number   // stale subscriptions removed
}

// ---- API payloads (validated at route layer) ----------------

export interface SubscribeBody {
  endpoint: string
  keys: {
    p256dh: string
    auth: string
  }
}

export interface UnsubscribeBody {
  endpoint: string
}

export interface SendBody {
  endpoint: string
  p256dh: string
  auth: string
  notification: PushPayload
}

export interface SendToUserBody {
  userId: string
  notification: PushPayload
}

export interface SendToAllBody {
  notification: PushPayload
}

// ---- Validation result (mirrors existing validation.ts) -----

export interface ValidationResult {
  valid: boolean
  errors: string[]
}
