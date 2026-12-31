// GET /api/cron/ai-visibility
// Monthly (vercel.json: "0 15 1 * *", 8 AM Pacific on the 1st).
//
// The AI visibility benchmark (Greg, 2026-12-02): asks Claude, with web search
// on, each question in VISIBILITY_PROMPTS, records whether LinkUp Golf came up
// (ai_visibility_checks), and emails the admins the month's report against the
// month before. Rules in src/lib/ai-visibility (score.ts, report.ts: pure,
// tested); the call in ask.ts.
//
// Checks CRON_SECRET itself (public in the middleware). Can be run by hand from
// the Vercel dashboard's Cron Jobs page. `?email=0` runs and records without
// emailing. No ANTHROPIC_API_KEY, no run.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { randomUUID } from 'crypto'
import { createAdminClient } from '@/lib/supabase-server'
import { askWithSearch, visibilityEnabled, VISIBILITY_MODEL } from '@/lib/ai-visibility/ask'
import { scoreAnswer, summarise, VISIBILITY_PROMPTS, type CheckRow } from '@/lib/ai-visibility/score'
import { buildVisibilityReport } from '@/lib/ai-visibility/report'
import { sendEmailBatch } from '@/lib/email/client'
import { todayAtVenue } from '@/lib/cancellation/policy'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import { logger } from '@/lib/logger'

export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store' // else Supabase reads are cached for a year (CLAUDE.md, gotcha 7)
export const maxDuration = 300

const ENGINE = 'claude'

export async function GET(request: NextRequest) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  }
  if (!visibilityEnabled()) {
    return NextResponse.json({ skipped: 'ANTHROPIC_API_KEY is not set' })
  }

  const admin = createAdminClient()

  // Last run's count, read before this run writes anything.
  const { data: last } = await admin
    .from('ai_visibility_checks')
    .select('run_id')
    .eq('engine', ENGINE)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  let previousNamed: number | null = null
  if (last?.run_id) {
    const { data: prev } = await admin
      .from('ai_visibility_checks')
      .select('mentioned, error')
      .eq('run_id', last.run_id)
    previousNamed = (prev ?? []).filter(r => !r.error && r.mentioned).length
  }

  // All at once: one at a time would outlast the function.
  const runId = randomUUID()
  const answers = await Promise.all(VISIBILITY_PROMPTS.map(async prompt => ({ prompt, result: await askWithSearch(prompt) })))

  const rows: (CheckRow & { answer: string | null })[] = answers.map(({ prompt, result }) =>
    result.ok
      ? { prompt, answer: result.text, error: null, ...scoreAnswer(result.text, result.sources) }
      : {
          prompt, answer: null, error: result.reason,
          mentioned: false, rank: null, competitors: [], linkupCited: false, linkupSearched: false, sources: [], excerpt: null,
        },
  )

  const { error: insertError } = await admin.from('ai_visibility_checks').insert(rows.map(r => ({
    run_id: runId,
    engine: ENGINE,
    model: VISIBILITY_MODEL,
    prompt: r.prompt,
    answer: r.answer,
    mentioned: r.mentioned,
    rank: r.rank,
    competitors: r.competitors,
    linkup_cited: r.linkupCited,
    linkup_searched: r.linkupSearched,
    sources: r.sources,
    excerpt: r.excerpt,
    error: r.error,
  })))
  if (insertError) {
    logger.error('AI visibility run not saved', {
      action: 'ai_visibility.save_failed',
      errorMessage: insertError.message,
    })
  }

  const summary = summarise(rows)
  let emailed = 0
  if (request.nextUrl.searchParams.get('email') !== '0' && summary.answered > 0) {
    const { data: admins } = await admin.from('members').select('email').eq('is_admin', true)
    const to = [...new Set((admins ?? []).map(a => a.email as string | null).filter((e): e is string => !!e))]
    const report = buildVisibilityReport(rows, { engine: 'Claude', previousNamed, date: todayAtVenue(AVIARA_TIMEZONE) })
    const result = await sendEmailBatch(to.map(address => ({ to: [address], subject: report.subject, html: report.html, text: report.text })))
    emailed = result.sent
  }

  logger.info('AI visibility run', {
    action: 'ai_visibility.run',
    metadata: { runId, ...summary, previousNamed, emailed },
  })
  return NextResponse.json({ runId, ...summary, previousNamed, emailed, saved: !insertError })
}
