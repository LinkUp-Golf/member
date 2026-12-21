// ============================================================
// Host assessments: which hosts Greg decides about, and what ending one means.
//
// Greg, 2026-12-20. Hosts get free membership for hosting, but keeping it is a
// judgement, not a count: a host may have a good reason for a gap. So nothing
// ends a host automatically. A host with no event on the calendar more than 30
// days ahead is put in front of an admin, who continues or revokes them with
// one click.
//
//   Continue  they stay a host, and aren't asked about again for 30 days.
//   Revoke    their host tag comes off in GHL (which suspends the host), and
//             they're emailed. Someone with a membership of their own simply
//             carries on. Someone whose membership came only from hosting
//             keeps member access for 14 days (HOST_GRACE_TAGS), then is a
//             guest.
//
// Admins are never assessed. Stripe isn't touched yet: the screen reminds the
// admin to resume the subscription by hand.
//
// Pure, so it's tested (src/__tests__/host-assessment.test.ts).
// ============================================================

import { HOST_COMMUNITY_TAGS, HOST_GRACE_TAGS, HOST_ROLE_TAGS, hasMembershipTag } from '@/lib/ghl/tags'
import { addDays } from '@/lib/partners/trial'

/** An event has to be further ahead than this for a host to need no assessment. */
export const ASSESS_DAYS_AHEAD = 30
/** How long Continue lasts before they're asked about again. */
export const CONTINUE_DAYS = 30
/** How long a revoked host with no membership of their own keeps access. */
export const GRACE_DAYS = 14

export type Decision = 'continue' | 'revoke'

/** The latest decision about a host. */
export interface LastDecision {
  decision: Decision
  review_on: string | null
}

/** Whether any of these scheduled event dates ('YYYY-MM-DD') is far enough ahead. */
export function hasEventFarAhead(eventDates: readonly string[], today: string): boolean {
  const limit = addDays(today, ASSESS_DAYS_AHEAD)
  return eventDates.some(d => d > limit)
}

export type AssessmentState = 'due' | 'continued' | 'fine'

/**
 * Where an active host stands today. An event far enough ahead settles it;
 * otherwise a Continue holds until its review day. A Revoke in their past (the
 * tag was given back since) doesn't: they start afresh.
 */
export function assessmentState(eventDates: readonly string[], last: LastDecision | null, today: string): AssessmentState {
  if (hasEventFarAhead(eventDates, today)) return 'fine'
  if (last?.decision === 'continue' && last.review_on && today < last.review_on) return 'continued'
  return 'due'
}

/** The day a host continued today is asked about again. */
export const reviewOn = (today: string): string => addDays(today, CONTINUE_DAYS)

const norm = (tag: string) => tag.trim().toLowerCase()

export interface RevokePlan {
  /** Host tags to take off, as they're spelled on the contact. */
  remove: string[]
  /** Grace tags to put on; empty for someone with a membership of their own. */
  add: string[]
  hadMembership: boolean
  /** First day without access, or null when nothing ends. */
  graceEndsOn: string | null
  /** Their tags afterwards. */
  tags: string[]
}

/** What revoking a host with these GHL tags changes. */
export function revokePlan(tags: readonly string[], today: string): RevokePlan {
  const hostTags = new Set(HOST_ROLE_TAGS.map(norm))
  const remove = tags.filter(t => hostTags.has(norm(t)))
  const hadMembership = hasMembershipTag([...tags])
  const slugs = new Set(
    Object.entries(HOST_COMMUNITY_TAGS).filter(([t]) => remove.some(r => norm(r) === norm(t))).map(([, slug]) => slug),
  )
  const add = hadMembership ? [] : Object.entries(HOST_GRACE_TAGS).filter(([, slug]) => slugs.has(slug)).map(([t]) => t)
  return {
    remove,
    add,
    hadMembership,
    graceEndsOn: add.length ? addDays(today, GRACE_DAYS) : null,
    tags: [...tags.filter(t => !remove.includes(t)), ...add],
  }
}

/** The grace tags among these, as they're spelled on the contact. */
export function graceTagsHeld(tags: readonly string[]): string[] {
  const grace = new Set(Object.keys(HOST_GRACE_TAGS).map(norm))
  return tags.filter(t => grace.has(norm(t)))
}

/**
 * Whether a revoked host's grace is over: its day has come, or they no longer
 * need it because they joined or were made a host again.
 */
export function graceIsOver(graceEndsOn: string, tags: readonly string[], today: string): boolean {
  if (today >= graceEndsOn) return true
  const host = new Set(HOST_ROLE_TAGS.map(norm))
  return hasMembershipTag([...tags]) || tags.some(t => host.has(norm(t)))
}
