// ============================================================
// Partner trials: a free month of LinkUp for a partner league's members.
//
// BabesGolf first (Greg, 2026-12-07). The partner is given one code a month
// (BabesGolf-Jan-27), usable for 30 days after it's issued by any number of
// people. Anyone with it signs up at /join/<partner> with name, email and
// phone and no payment details, and gets full access for 30 days: the GHL tag
// PARTNER_TRIAL_TAGS names (trial-babesgolf). One trial per person per
// partner, ever, matched by email or by phone (partner_trials' two unique
// indexes); GHL can't enforce that across codes.
//
// She can't join an event dated on or after the day her trial ends. She is
// emailed 5 days before it ends and on the day, both times invited to join;
// on the day the daily cron takes the tag off, which leaves her a guest. If
// she has become a member by then (a membership tag), the trial is marked
// converted and nothing is sent.
//
// Pure, so it's tested (src/__tests__/partner-trial.test.ts). Safe in the
// browser: the directory's label reads partnerName.
// ============================================================

import { toCsv } from '@/lib/csv'

export interface PartnerConfig {
  /** partner_trials.partner, and the /join/<key> path. */
  key: string
  /** How the partner is named to members, and the directory label. */
  name: string
  /** The GHL tag the free month is (a key of PARTNER_TRIAL_TAGS). */
  trialTag: string
  /** Left on the contact for good (PARTNER_SOURCE_TAGS). */
  sourceTag: string
}

export const PARTNERS: Record<string, PartnerConfig> = {
  babesgolf: { key: 'babesgolf', name: 'BabesGolf', trialTag: 'trial-babesgolf', sourceTag: 'source-babesgolf' },
}

/** How long the free month is, in days. */
export const TRIAL_DAYS = 30
/** How long a code can be used after it's issued, in days. */
export const CODE_VALID_DAYS = 30
/** How many days before the end the reminder goes. */
export const REMINDER_DAYS_BEFORE = 5

export function partnerConfig(key: string | null | undefined): PartnerConfig | null {
  return key ? PARTNERS[key.trim().toLowerCase()] ?? null : null
}

/** The partner's name ('BabesGolf'); the key itself for one we don't know. */
export function partnerName(key: string): string {
  return partnerConfig(key)?.name ?? key
}

// ---- Dates ('YYYY-MM-DD', the venue's calendar day) ----------

/** A day plus n days. UTC arithmetic, so a DST change can't move it. */
export function addDays(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`)
  d.setUTCDate(d.getUTCDate() + n)
  return d.toISOString().slice(0, 10)
}

/** 'Wednesday, January 14', as the emails and the sign-up page say a day. */
export function formatDay(day: string): string {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-US', {
    weekday: 'long', month: 'long', day: 'numeric', timeZone: 'UTC',
  })
}

/** The first day without access for a trial started on `startedOn`. */
export function trialExpiresOn(startedOn: string): string {
  return addDays(startedOn, TRIAL_DAYS)
}

/** The last day of a trial: the day before it expires. */
export function lastTrialDay(expiresOn: string): string {
  return addDays(expiresOn, -1)
}

/** Until when a code issued on `issuedOn` can be used (that day included). */
export function codeValidUntil(issuedOn: string): string {
  return addDays(issuedOn, CODE_VALID_DAYS)
}

/** Whether a code can be used today. */
export function codeIsOpen(code: { issued_on: string; valid_until: string }, today: string): boolean {
  return code.issued_on <= today && today <= code.valid_until
}

/**
 * Whether someone on a trial ending `expiresOn` may join an event on
 * `eventDate`: only before the day it ends (Greg, 2026-12-07).
 */
export function trialAllowsDate(expiresOn: string, eventDate: string): boolean {
  return eventDate < expiresOn
}

// ---- What the daily cron does --------------------------------

export type TrialStep = 'converted' | 'end' | 'remind' | null

/**
 * What today means for an active trial. A membership ends the trial as
 * converted whatever the date; otherwise the end on or after `expires_on`, and
 * the reminder from REMINDER_DAYS_BEFORE days before it, once.
 */
export function trialStep(
  trial: { status: string; expires_on: string; reminder_sent_at: string | null },
  today: string,
  hasMembership: boolean,
): TrialStep {
  if (trial.status !== 'active') return null
  if (hasMembership) return 'converted'
  if (today >= trial.expires_on) return 'end'
  if (!trial.reminder_sent_at && today >= addDays(trial.expires_on, -REMINDER_DAYS_BEFORE)) return 'remind'
  return null
}

// ---- Who someone is -----------------------------------------

export function normaliseEmail(email: string): string {
  return email.trim().toLowerCase()
}

/** Digits only, the last ten: '+1 (619) 555-0100' and '619.555.0100' match. */
export function normalisePhone(phone: string): string {
  return phone.replace(/\D/g, '').slice(-10)
}

export function normaliseCode(code: string): string {
  return code.trim().toLowerCase()
}

// ---- The sign-up form ---------------------------------------

export interface SignupInput {
  first_name: string
  last_name: string
  email: string
  phone: string
  code: string
}

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

/** The form's fields, trimmed, or the first thing wrong with them. */
export function parseSignup(body: unknown): { ok: true; value: SignupInput } | { ok: false; error: string } {
  const b = (body ?? {}) as Record<string, unknown>
  const str = (k: string, max: number) => (typeof b[k] === 'string' ? (b[k] as string).trim().slice(0, max) : '')
  const value: SignupInput = {
    first_name: str('first_name', 60),
    last_name: str('last_name', 60),
    email: str('email', 200),
    phone: str('phone', 30),
    code: str('code', 60),
  }
  if (!value.first_name || !value.last_name) return { ok: false, error: 'Please enter your first and last name.' }
  if (!EMAIL_RE.test(value.email)) return { ok: false, error: 'Please enter a valid email address.' }
  if (normalisePhone(value.phone).length !== 10) return { ok: false, error: 'Please enter a 10-digit phone number.' }
  if (!value.code) return { ok: false, error: 'Please enter your code.' }
  return { ok: true, value }
}

export type SignupRefusal = 'bad_code' | 'code_closed' | 'already_had_trial' | 'already_member'

export const SIGNUP_MESSAGES: Record<SignupRefusal, string> = {
  bad_code: 'That code isn’t one we recognise. Please check it and try again.',
  code_closed: 'That code is no longer open. Please ask for this month’s code.',
  already_had_trial: 'You’ve already had your free month with LinkUp Golf. We’d love to have you as a member.',
  already_member: 'You’re already a LinkUp Golf member. Sign in with your email to get started.',
}

// ---- The admin's CSV ----------------------------------------

export interface TrialReportRow {
  first_name: string
  last_name: string
  email: string
  phone: string
  started_on: string
  code: string
  /** 'Jan 14 Aviara', one per event joined. */
  events: string[]
}

/**
 * A cell Excel won't run as a formula. What people typed reaches this file, and
 * a phone number typed '+1 619…' or a name starting '=' would otherwise be
 * read as one.
 */
export function safeCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
}

/** The list Greg sends BabesGolf (his choice of columns, 2026-12-07). */
export function trialReportCsv(rows: TrialReportRow[]): string {
  return toCsv(
    ['First name', 'Last name', 'Email', 'Phone', 'Signed up', 'Code', 'Events joined'],
    rows.map(r => [r.first_name, r.last_name, r.email, r.phone, r.started_on, r.code, r.events.join('; ')].map(safeCell)),
  )
}
