// The pair screen's data: both members' own words, and the AI's kept view of
// the pair. Server-only, service role (match_pair_views and
// member_match_readings have RLS on and no policies).
//
// A member who hasn't written answers yet is shown, and sent to the AI, as
// their profile's three summaries (startingAnswers), marked source "profile",
// so the admin can tell written answers from profile text.

import type { createAdminClient } from '@/lib/supabase-server'
import { titleCaseName } from '@/lib/utils'
import { hasAnyAnswer, type Answers, type MatchReading } from './rules'
import { loadReading } from './store'
import { startingAnswers } from './summary'
import { pairHash, pairOrder, type PairView } from './pair'

type AdminClient = ReturnType<typeof createAdminClient>

export interface PairSide {
  id: string
  firstName: string
  /** "answers": their five written answers. "profile": their profile summaries, since they haven't written any. */
  source: 'answers' | 'profile'
  answers: Answers
  /** Their reading, if it's of these answers. Server-side only: the route doesn't send it. */
  reading: MatchReading | null
}

export async function loadPairSide(admin: AdminClient, memberId: string): Promise<PairSide | null> {
  const [memberRes, row] = await Promise.all([
    admin
      .from('members')
      .select('id, first_name, profile:member_profiles(business_description, golfer_description, non_golf_hobbies)')
      .eq('id', memberId)
      .maybeSingle(),
    loadReading(admin, memberId),
  ])
  if (memberRes.error) throw new Error(memberRes.error.message)
  const m = memberRes.data as { id: string; first_name: string | null; profile: unknown } | null
  if (!m) return null
  const profile = (Array.isArray(m.profile) ? m.profile[0] : m.profile) as Parameters<typeof startingAnswers>[1]
  const written = row && hasAnyAnswer(row.answers)
  return {
    id: m.id,
    firstName: titleCaseName((m.first_name ?? '').trim()) || 'This member',
    source: written ? 'answers' : 'profile',
    answers: written ? row.answers : startingAnswers(null, profile ?? null),
    reading: written && row.reading && row.read_hash === row.answers_hash ? row.reading : null,
  }
}

/** Both members' answers in pair order, hashed: what a kept view must match. */
export function hashFor(x: PairSide, y: PairSide): string {
  const [first] = pairOrder(x.id, y.id)
  return first === x.id ? pairHash(x.answers, y.answers) : pairHash(y.answers, x.answers)
}

export interface KeptView {
  view: PairView
  askedAt: string
  /** False once either member's words have changed since it was asked. */
  current: boolean
}

export async function loadPairView(admin: AdminClient, x: PairSide, y: PairSide): Promise<KeptView | null> {
  const [a, b] = pairOrder(x.id, y.id)
  const { data, error } = await admin
    .from('match_pair_views')
    .select('view, answers_hash, asked_at')
    .eq('member_a', a)
    .eq('member_b', b)
    .maybeSingle()
  if (error) throw new Error(`match_pair_views: ${error.message}`)
  if (!data) return null
  return { view: data.view as PairView, askedAt: data.asked_at as string, current: data.answers_hash === hashFor(x, y) }
}

export async function savePairView(
  admin: AdminClient,
  x: PairSide,
  y: PairSide,
  view: PairView,
  model: string,
  askedBy: string,
): Promise<string> {
  const [a, b] = pairOrder(x.id, y.id)
  const askedAt = new Date().toISOString()
  const { error } = await admin.from('match_pair_views').upsert({
    member_a: a,
    member_b: b,
    answers_hash: hashFor(x, y),
    view,
    verdict: view.verdict,
    model,
    asked_by: askedBy,
    asked_at: askedAt,
  }, { onConflict: 'member_a,member_b' })
  if (error) throw new Error(`match_pair_views: ${error.message}`)
  return askedAt
}
