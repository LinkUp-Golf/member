export const dynamic = 'force-dynamic'

// GET   /api/match-survey — whether the member can use Curated Introductions
//   (`eligible`), whether they've turned it on before (`completed`) and now
//   (`enabled`), their five written answers (started from the profile's
//   summaries if they haven't written any), what the AI understood from them
//   (`reading`), and which private details their profile is missing.
// PUT   /api/match-survey — { answers }: saves the five written answers and
//   turns Curated Introductions on. Fast: the AI reads them afterwards, when
//   the page calls POST /api/match-survey/reading.
// PATCH /api/match-survey — { enabled }: the "Turn on Curated Introductions"
//   switch, for a member who has already turned it on once. Off takes them out
//   of other members' lists and stops introductions to them; answers are kept.
//
// Phase 3 (docs/curated-introductions/phase-3-plan.md): the checkbox survey
// is gone from the screen. Its stored answers stay in member_match_profiles
// and the matching still reads them until piece 3 reads the written ones.
//
// Service role throughout: member_match_profiles and member_match_readings
// have RLS on and no policies. The member id always comes from the session.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { hasHostMembership, hasMembershipTag, hasTrialTag } from '@/lib/ghl/tags'
import { logActivity } from '@/lib/activity/log'
import { logger } from '@/lib/logger'
import { eligibleForIntroductions, toMatchProfile } from '@/lib/matching/survey'
import { ANSWER_PROMPTS, missingAnswers, validateAnswers } from '@/lib/matching/reading/rules'
import { loadCategories, loadReading, saveAnswers } from '@/lib/matching/reading/store'
import { readingSummary, startingAnswers } from '@/lib/matching/reading/summary'
import type { AuthContext } from '@/lib/auth/types'

/** Which private details (on More → Profile) the member hasn't given. "Prefer not to say" counts as given. */
function missingPrivate(row: Record<string, unknown> | null): string[] {
  const out: string[] = []
  if (!row?.gender) out.push('gender')
  if (!row?.date_of_birth && row?.dob_prefer_not !== true) out.push('date of birth')
  return out
}

// Guests are let through so the page gets an answer ("not eligible") rather
// than a 403 it would have to interpret.
export const GET = withAuth(async (_req: NextRequest, ctx: AuthContext) => {
  const admin = createAdminClient()
  try {
    const [memberRes, profileRes, matchRes, reading] = await Promise.all([
      admin.from('members').select('home_course_id, membership_status, ghl_tags').eq('id', ctx.userId).maybeSingle(),
      admin
        .from('member_profiles')
        .select('business_description, non_golf_hobbies, golfer_description')
        .eq('id', ctx.userId)
        .maybeSingle(),
      admin.from('member_match_profiles').select('*').eq('member_id', ctx.userId).maybeSingle(),
      loadReading(admin, ctx.userId),
    ])
    if (memberRes.error || matchRes.error) throw new Error(memberRes.error?.message ?? matchRes.error?.message)

    const member = memberRes.data
    const match = toMatchProfile(matchRes.data)
    const eligible = member
      ? eligibleForIntroductions({
          home_course_id: member.home_course_id,
          membership_status: member.membership_status,
          // A partner's free month is full access (Greg, 2026-12-07); a host
          // is a member of their community (Greg, 2026-12-12).
          hasMembership: hasMembershipTag(member.ghl_tags ?? []) || hasTrialTag(member.ghl_tags ?? [])
            || hasHostMembership(member.ghl_tags ?? []),
        })
      : false
    const completed = Boolean(match.completed_at)
    const current = reading && reading.read_hash === reading.answers_hash ? reading.reading : null
    const summary = current ? readingSummary(current, await loadCategories(admin)) : null

    return NextResponse.json({
      eligible,
      completed,
      enabled: completed && match.open_to_suggestions,
      answers: startingAnswers(reading?.answers ?? null, profileRes.data),
      saved: Boolean(reading),
      reading: {
        status: !reading ? 'none' : current ? 'read' : reading.status,
        summary,
        readAt: current ? reading?.read_at ?? null : null,
      },
      missingPrivate: missingPrivate(matchRes.data),
    })
  } catch (err) {
    logger.error('Match survey read failed', {
      action: 'match_survey.read',
      errorMessage: err instanceof Error ? err.message : String(err),
    })
    return NextResponse.json({ error: 'Could not load your answers.' }, { status: 500 })
  }
}, { allowGuests: true })

export const PUT = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const body = await req.json().catch(() => null) as { answers?: unknown } | null
  const { valid, errors, answers } = validateAnswers(body?.answers)
  if (!valid) return NextResponse.json({ error: errors[0], errors }, { status: 400 })
  const missing = missingAnswers(answers)
  if (missing.length) {
    const labels = missing.map(k => ANSWER_PROMPTS.find(p => p.key === k)?.label ?? k)
    return NextResponse.json({ error: `Please answer: ${labels.join('; ')}.`, missing }, { status: 400 })
  }

  const admin = createAdminClient()
  const saved = await saveAnswers(admin, ctx.userId, answers)
  if (!saved.ok) {
    logger.error('Match answers save failed', { action: 'match_survey.save', errorMessage: saved.errors[0] })
    return NextResponse.json({ error: 'Could not save your answers. Please try again.' }, { status: 500 })
  }

  const { data: existing, error: readError } = await admin
    .from('member_match_profiles')
    .select('completed_at')
    .eq('member_id', ctx.userId)
    .maybeSingle()
  if (readError) {
    return NextResponse.json({ error: 'Your answers were saved, but Curated Introductions could not be turned on. Please try again.' }, { status: 500 })
  }

  // Saving turns it on. The first time is the one the admin queue orders by;
  // later edits don't send a member back to the front of it. Only these
  // columns are written, so the old checkbox answers in the row are kept.
  const now = new Date().toISOString()
  const completedAt = (existing?.completed_at as string | null | undefined) ?? now
  const { error: matchError } = await admin.from('member_match_profiles').upsert({
    member_id: ctx.userId,
    open_to_suggestions: true,
    completed_at: completedAt,
    updated_at: now,
  }, { onConflict: 'member_id' })
  if (matchError) {
    logger.error('Curated Introductions switch-on failed', { action: 'match_survey.save', errorMessage: matchError.message })
    return NextResponse.json({ error: 'Your answers were saved, but Curated Introductions could not be turned on. Please try again.' }, { status: 500 })
  }

  if (!existing?.completed_at) {
    void logActivity({ memberId: ctx.memberId, action: 'match_survey_completed', courseId: ctx.homeCourseId })
  }

  return NextResponse.json({ completed: true, completedAt, enabled: true, changed: saved.changed })
})

export const PATCH = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const body = await req.json().catch(() => null) as { enabled?: unknown } | null
  if (typeof body?.enabled !== 'boolean') {
    return NextResponse.json({ error: 'Missing enabled' }, { status: 400 })
  }

  const admin = createAdminClient()
  const { data, error } = await admin
    .from('member_match_profiles')
    .update({ open_to_suggestions: body.enabled, updated_at: new Date().toISOString() })
    .eq('member_id', ctx.userId)
    .not('completed_at', 'is', null)
    .select('open_to_suggestions')
  if (error) {
    logger.error('Curated Introductions switch failed', { action: 'match_survey.toggle', errorMessage: error.message })
    return NextResponse.json({ error: 'Could not change that. Please try again.' }, { status: 500 })
  }
  if (!data || data.length === 0) {
    // Nothing answered yet: turning it on is saving the answers.
    return NextResponse.json({ error: 'Answer the questions below to turn on Curated Introductions.' }, { status: 409 })
  }
  return NextResponse.json({ enabled: data[0]?.open_to_suggestions === true })
})
