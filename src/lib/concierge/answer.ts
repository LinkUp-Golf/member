// Asking Claude. Server-only. One call per email: the calendar is in the
// message, so there's nothing to look up and no tool loop.
//
// ANTHROPIC_API_KEY unset means the concierge is off: emails are logged and
// left for Greg, and nothing is sent.

import Anthropic from '@anthropic-ai/sdk'
import { CONCIERGE_SYSTEM_PROMPT, DECISION_SCHEMA, parseDecision, type ConciergeDecision } from './prompt'

export const CONCIERGE_MODEL = 'claude-opus-5-5'

export const conciergeEnabled = (): boolean => !!process.env.ANTHROPIC_API_KEY

let _client: Anthropic | null = null
function client(): Anthropic {
  if (!_client) _client = new Anthropic({ timeout: 50_000, maxRetries: 1 })
  return _client
}

export type AnswerResult =
  | { ok: true; decision: ConciergeDecision }
  | { ok: false; reason: string }

export async function askConcierge(userMessage: string): Promise<AnswerResult> {
  try {
    const response = await client().beta.messages.create({
      model: CONCIERGE_MODEL,
      max_tokens: 16000,
      // A refusal on a false positive is retried on another model by the API
      // itself, rather than leaving a member unanswered.
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: {
        effort: 'medium',
        format: { type: 'json_schema', schema: DECISION_SCHEMA as unknown as Record<string, unknown> },
      },
      system: CONCIERGE_SYSTEM_PROMPT,
      messages: [{ role: 'user', content: userMessage }],
    })

    if (response.stop_reason === 'refusal') return { ok: false, reason: 'refused' }
    if (response.stop_reason === 'max_tokens') return { ok: false, reason: 'too long' }

    const text = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map(b => b.text)
      .join('')
    const decision = parseDecision(text)
    return decision ? { ok: true, decision } : { ok: false, reason: 'unreadable answer' }
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return { ok: false, reason: 'Claude rate limit' }
    if (err instanceof Anthropic.APIError) return { ok: false, reason: `Claude API ${err.status ?? ''}: ${err.message}` }
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}
