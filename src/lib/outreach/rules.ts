// External Outreach — the rules (Greg, 2026-12-12). Pure, so tested
// (src/__tests__/external-outreach.test.ts).
//
// A paid prospecting service beside Curated Introductions. The member
// describes an Ideal Client Profile (ICP): industries, company size (by
// employees or by revenue), roles, years of experience; and, optionally, the
// outreach message. Discuss books a call with Greg; Start issues a $500 Stripe
// invoice, due in 7 days. Thirty days after a start the member is emailed to
// end, renew as is, or renew with edits.
//
// Values are stored as their labels, so the CSV log reads as the member chose.

import { toCsv } from '@/lib/csv'
import { SURVEY_INDUSTRIES, ROLES } from '@/lib/matching/survey'

export const OUTREACH_PRICE_USD = 500
export const OUTREACH_DAYS_UNTIL_DUE = 7
/** A start or renewal covers this many days; the renewal email goes out after it. */
export const OUTREACH_PERIOD_DAYS = 30
export const OUTREACH_WEEKLY_MAX = 1000
export const OUTREACH_MONTHLY_MAX = 4000

/** Stripe metadata key carrying the period's id, for the webhook. */
export const OUTREACH_METADATA_KEY = 'linkup_outreach_period_id'

export const OUTREACH_INDUSTRIES: readonly string[] = SURVEY_INDUSTRIES
export const OUTREACH_ROLES: readonly string[] = ROLES.map(r => r.label)

export type SizeMetric = 'employees' | 'revenue'

export const COMPANY_SIZES_BY: Record<SizeMetric, readonly string[]> = {
  employees: ['1–10 employees', '11–50 employees', '51–200 employees', '201–1,000 employees', '1,000+ employees'],
  revenue: ['Under $1M revenue', '$1M–$10M revenue', '$10M–$50M revenue', '$50M–$250M revenue', '$250M+ revenue'],
}

export const EXPERIENCE_OPTIONS: readonly string[] = [
  '0–5 years',
  '5–10 years',
  '10–20 years',
  '20+ years',
]

export const OTHER_MAX = 60
export const MESSAGE_MAX = 2000

export interface Icp {
  industries: string[]
  industry_other: string
  size_metric: SizeMetric
  company_sizes: string[]
  roles: string[]
  role_other: string
  experience: string[]
  message: string
}

export const EMPTY_ICP: Icp = {
  industries: [],
  industry_other: '',
  size_metric: 'employees',
  company_sizes: [],
  roles: [],
  role_other: '',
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

/**
 * The ICP from a request body. Anything not on a list is dropped rather than
 * refused: the form only offers listed choices, so an unknown one is stale.
 */
export function parseIcp(body: unknown): Icp {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>
  const size_metric: SizeMetric = b.size_metric === 'revenue' ? 'revenue' : 'employees'
  const message = typeof b.message === 'string' ? b.message.trim().slice(0, MESSAGE_MAX) : ''
  return {
    industries: pick(b.industries, OUTREACH_INDUSTRIES),
    industry_other: text(b.industry_other, OTHER_MAX),
    size_metric,
    company_sizes: pick(b.company_sizes, COMPANY_SIZES_BY[size_metric]),
    roles: pick(b.roles, OUTREACH_ROLES),
    role_other: text(b.role_other, OTHER_MAX),
    experience: pick(b.experience, EXPERIENCE_OPTIONS),
    message,
  }
}

/** True when the member chose nothing to aim at. The message alone isn't an ICP. */
export function icpIsEmpty(icp: Icp): boolean {
  return (
    icp.industries.length === 0 &&
    !icp.industry_other &&
    icp.company_sizes.length === 0 &&
    icp.roles.length === 0 &&
    !icp.role_other &&
    icp.experience.length === 0
  )
}

/** The ICP in a sentence or two, for the admin email and the invoice memo. */
export function describeIcp(icp: Icp): string {
  const parts: string[] = []
  const industries = [...icp.industries, ...(icp.industry_other ? [icp.industry_other] : [])]
  const roles = [...icp.roles, ...(icp.role_other ? [icp.role_other] : [])]
  if (industries.length) parts.push(`Industry: ${industries.join(', ')}`)
  if (icp.company_sizes.length) parts.push(`Company size: ${icp.company_sizes.join(', ')}`)
  if (roles.length) parts.push(`Role: ${roles.join(', ')}`)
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
    ['Sent', 'Member', 'Email', 'Button', 'Industry', 'Company size by', 'Company size', 'Role', 'Years of experience', 'Outreach message'],
    rows.map(r => [
      r.created_at,
      r.member_name,
      r.member_email,
      ACTION_LABEL[r.action] ?? r.action,
      [...r.industries, ...(r.industry_other ? [r.industry_other] : [])].join('; '),
      r.company_sizes.length ? (r.size_metric === 'revenue' ? 'Revenue' : 'Employees') : '',
      r.company_sizes.join('; '),
      [...r.roles, ...(r.role_other ? [r.role_other] : [])].join('; '),
      r.experience.join('; '),
      r.message ?? '',
    ].map(v => safeCell(v ?? ''))),
  ) + '\r\n'
}
