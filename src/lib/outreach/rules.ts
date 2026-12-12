// External Outreach — the rules (Greg, 2026-12-12). Pure, so tested
// (src/__tests__/external-outreach.test.ts).
//
// A paid prospecting service beside Curated Introductions. The member
// describes an Ideal Client Profile (ICP): industry, role and company size (by
// headcount and/or by revenue) typed in their own words, years of experience
// picked from a short list; and, optionally, the outreach message. Discuss
// books a call with Greg; Start issues a $500 Stripe invoice, due in 7 days.
// Thirty days after a start the member is emailed to end, renew as is, or
// renew with edits.
//
// Typed rather than picked (Greg, same day): a list never has the member's own
// words for who they sell to, and the team reads every profile anyway.

import { toCsv } from '@/lib/csv'

export const OUTREACH_PRICE_USD = 500
export const OUTREACH_DAYS_UNTIL_DUE = 7
/** A start or renewal covers this many days; the renewal email goes out after it. */
export const OUTREACH_PERIOD_DAYS = 30
export const OUTREACH_WEEKLY_MAX = 1000
export const OUTREACH_MONTHLY_MAX = 4000

/** Stripe metadata key carrying the period's id, for the webhook. */
export const OUTREACH_METADATA_KEY = 'linkup_outreach_period_id'

/**
 * Greg's message, shown in the empty box as its placeholder. A member who
 * leaves the box blank is sent this one.
 */
export const DEFAULT_OUTREACH_MESSAGE =
  'LinkUp Golf is a curated business community for golfers. Based on your industry and role, you are a very good match for one of our members. Would you welcome an introduction to this member over a round of golf at The Park Hyatt Aviara or their private club?'

export const EXPERIENCE_OPTIONS: readonly string[] = [
  '0–5 years',
  '5–10 years',
  '10–20 years',
  '20+ years',
]

/** Longest typed answer: room to list a few industries or roles. */
export const ANSWER_MAX = 200
export const MESSAGE_MAX = 2000

export interface Icp {
  industry: string
  role: string
  size_headcount: string
  size_revenue: string
  experience: string[]
  message: string
}

export const EMPTY_ICP: Icp = {
  industry: '',
  role: '',
  size_headcount: '',
  size_revenue: '',
  experience: [],
  message: '',
}

export type OutreachAction = 'discuss' | 'start' | 'renew' | 'renew_edited'
export const OUTREACH_ACTIONS: readonly OutreachAction[] = ['discuss', 'start', 'renew', 'renew_edited']

function pick(value: unknown, allowed: readonly string[]): string[] {
  if (!Array.isArray(value)) return []
  const set = new Set(allowed)
  return Array.from(new Set(value.filter((v): v is string => typeof v === 'string' && set.has(v))))
}

function text(value: unknown, max: number): string {
  return typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, max) : ''
}

/** The ICP from a request body: typed answers trimmed and capped, experience kept to the list. */
export function parseIcp(body: unknown): Icp {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  return {
    industry: text(b.industry, ANSWER_MAX),
    role: text(b.role, ANSWER_MAX),
    size_headcount: text(b.size_headcount, ANSWER_MAX),
    size_revenue: text(b.size_revenue, ANSWER_MAX),
    experience: pick(b.experience, EXPERIENCE_OPTIONS),
    message: typeof b.message === 'string' ? b.message.trim().slice(0, MESSAGE_MAX) : '',
  }
}

/** True when the member gave nothing to aim at. The message alone isn't an ICP. */
export function icpIsEmpty(icp: Icp): boolean {
  return !icp.industry && !icp.role && !icp.size_headcount && !icp.size_revenue && icp.experience.length === 0
}

/** The ICP in a sentence or two, for the admin email. */
export function describeIcp(icp: Icp): string {
  const parts: string[] = []
  if (icp.industry) parts.push(`Industry: ${icp.industry}`)
  if (icp.role) parts.push(`Role: ${icp.role}`)
  if (icp.size_headcount) parts.push(`Headcount: ${icp.size_headcount}`)
  if (icp.size_revenue) parts.push(`Revenue: ${icp.size_revenue}`)
  if (icp.experience.length) parts.push(`Experience: ${icp.experience.join(', ')}`)
  return parts.length ? parts.join(' · ') : 'No ICP given'
}

// ---- Periods and renewal --------------------------------------

export type PeriodStatus = 'pending' | 'invoiced' | 'paid' | 'void' | 'ended'

export interface PeriodLike {
  status: PeriodStatus
  started_at: string
  renewal_email_sent_at: string | null
}

const DAY_MS = 24 * 60 * 60 * 1000

/** The service is running on this period: started and neither ended nor voided. */
export function periodIsLive(p: PeriodLike): boolean {
  return p.status === 'pending' || p.status === 'invoiced' || p.status === 'paid'
}

/** When the period's 30 days are up. */
export function periodEndsAt(p: Pick<PeriodLike, 'started_at'>): Date {
  return new Date(Date.parse(p.started_at) + OUTREACH_PERIOD_DAYS * DAY_MS)
}

/**
 * The member's latest period, the one that decides what the page shows. The
 * list is the member's periods in any order.
 */
export function latestPeriod<T extends PeriodLike>(periods: T[]): T | null {
  let latest: T | null = null
  for (const p of periods) {
    if (!latest || Date.parse(p.started_at) > Date.parse(latest.started_at)) latest = p
  }
  return latest
}

/**
 * What the member's page shows:
 *   none     nothing running — the form with Discuss and Start;
 *   active   inside the 30 days — the status, and the ICP to look at;
 *   renewal  the 30 days are up — end, renew as is, or renew with edits.
 */
export type OutreachStage = 'none' | 'active' | 'renewal'

export function outreachStage(latest: PeriodLike | null, now: Date): OutreachStage {
  if (!latest || !periodIsLive(latest)) return 'none'
  return now.getTime() >= periodEndsAt(latest).getTime() ? 'renewal' : 'active'
}

/** The cron sends the renewal email once, on a live latest period whose 30 days are up. */
export function renewalEmailDue(latest: PeriodLike, now: Date): boolean {
  return outreachStage(latest, now) === 'renewal' && !latest.renewal_email_sent_at
}

/** The Stripe invoice's one line. */
export function invoiceLine(startedAt: Date): string {
  const from = startedAt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'America/Los_Angeles' })
  return `LinkUp Golf External Outreach · 30 days from ${from} · up to ${OUTREACH_MONTHLY_MAX.toLocaleString('en-US')} outreaches`
}

// ---- The log as a CSV -----------------------------------------

export interface RequestRow extends Icp {
  created_at: string
  member_name: string
  member_email: string
  action: OutreachAction
}

const ACTION_LABEL: Record<OutreachAction, string> = {
  discuss: 'Discuss',
  start: 'Start',
  renew: 'Renew as is',
  renew_edited: 'Renew with edits',
}

/** Spreadsheet formula injection: a cell starting with = + - @ is read as text. */
export function safeCell(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value
}

export function requestsCsv(rows: RequestRow[]): string {
  return toCsv(
    ['Sent', 'Member', 'Email', 'Button', 'Industry', 'Role', 'Company size (headcount)', 'Company size (revenue)', 'Years of experience', 'Outreach message'],
    rows.map(r => [
      r.created_at,
      r.member_name,
      r.member_email,
      ACTION_LABEL[r.action] ?? r.action,
      r.industry,
      r.role,
      r.size_headcount,
      r.size_revenue,
      r.experience.join('; '),
      // Blank means Greg's default message goes out.
      r.message || 'Default message',
    ].map(v => safeCell(v ?? ''))),
  ) + '\r\n'
}
