// Asking Claude which of a host's words are about whom. Server-only. Prompt,
// schema and the check on the answer are in ./rules.

import Anthropic from '@anthropic-ai/sdk'
import { SORT_SCHEMA, SORT_SYSTEM_PROMPT, parseSorted, sortUserMessage, type Kept, type NotePlayer, type SortedReply } from './rules'

export const SORT_MODEL = 'claude-opus-5-5'

export type SortResult = { ok: true; sorted: SortedReply } | { ok: false; reason: string }

let _client: Anthropic | null = null
function client(): Anthropic {
  // Inside the webhook's 60 seconds, with no second try: the cron retries.
  if (!_client) _client = new Anthropic({ timeout: 45_000, maxRetries: 0 })
  return _client
}

/** One structured-output call; the caller checks the answer. */
export async function askJson(
  system: string,
  user: string,
  schema: unknown,
): Promise<{ ok: true; text: string } | { ok: false; reason: string }> {
  if (!process.env.ANTHROPIC_API_KEY) return { ok: false, reason: 'ANTHROPIC_API_KEY not set' }
  try {
    const response = await client().beta.messages.create({
      model: SORT_MODEL,
      max_tokens: 16000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: {
        effort: 'medium',
        format: { type: 'json_schema', schema: schema as Record<string, unknown> },
      },
      system,
      messages: [{ role: 'user', content: user }],
    })
    if (response.stop_reason === 'refusal') return { ok: false, reason: 'refused' }
    if (response.stop_reason === 'max_tokens') return { ok: false, reason: 'too long' }
    const text = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map(b => b.text)
      .join('')
    return { ok: true, text }
  } catch (err) {
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

export async function sortReply(
  players: readonly NotePlayer[],
  body: string,
  kept: readonly Kept[] = [],
): Promise<SortResult> {
  const answer = await askJson(SORT_SYSTEM_PROMPT, sortUserMessage(players, body), SORT_SCHEMA)
  if (!answer.ok) return answer
  const sorted = parseSorted(answer.text, players, body, kept)
  return sorted ? { ok: true, sorted } : { ok: false, reason: 'unreadable answer' }
}
