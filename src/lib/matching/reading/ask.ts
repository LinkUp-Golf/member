// Asking Claude about Curated Introductions. Server-only.
//   askForReading: one member's answers, read into a profile, only when the
//     answers changed (./store decides). Rules, prompt and checks in ./rules.
//   askPairView: one pair, only when an admin presses Ask AI. In ./pair.
//
// ANTHROPIC_API_KEY unset means no AI: answers are saved and left "pending",
// Ask AI says it's off, and nothing fails for the member.

import Anthropic from '@anthropic-ai/sdk'
import {
  READING_SCHEMA,
  parseReading,
  readingSystemPrompt,
  readingUserMessage,
  type Answers,
  type Category,
  type MatchReading,
  type RawReading,
} from './rules'
import { PAIR_SCHEMA, PAIR_SYSTEM, pairUserMessage, parsePairView, type PairView } from './pair'

export const READING_MODEL = 'claude-opus-5-5'

export const readingEnabled = (): boolean => !!process.env.ANTHROPIC_API_KEY

let _client: Anthropic | null = null
function client(): Anthropic {
  if (!_client) _client = new Anthropic({ timeout: 60_000, maxRetries: 1 })
  return _client
}

type Tokens = { input: number; output: number }
export type AskResult<T> = { ok: true; value: T; tokens: Tokens } | { ok: false; reason: string }

/** One structured-output call; `parse` checks the answer. */
async function askStructured<T>(
  system: string,
  user: string,
  schema: unknown,
  parse: (text: string) => T | null,
): Promise<AskResult<T>> {
  try {
    const response = await client().beta.messages.create({
      model: READING_MODEL,
      max_tokens: 16000,
      // A refusal on a false positive is retried on another model by the API
      // itself, rather than leaving the member unread.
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
    const value = parse(text)
    if (!value) return { ok: false, reason: 'unreadable answer' }
    return {
      ok: true,
      value,
      tokens: { input: response.usage.input_tokens ?? 0, output: response.usage.output_tokens ?? 0 },
    }
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return { ok: false, reason: 'Claude rate limit' }
    if (err instanceof Anthropic.APIError) return { ok: false, reason: `Claude API ${err.status ?? ''}: ${err.message}` }
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}

export type ReadResult =
  | { ok: true; reading: RawReading; tokens: Tokens }
  | { ok: false; reason: string }

export async function askForReading(answers: Answers, categories: readonly Category[]): Promise<ReadResult> {
  const r = await askStructured(readingSystemPrompt(categories), readingUserMessage(answers), READING_SCHEMA, parseReading)
  return r.ok ? { ok: true, reading: r.value, tokens: r.tokens } : r
}

export async function askPairView(
  a: { answers: Answers; reading: MatchReading | null },
  b: { answers: Answers; reading: MatchReading | null },
): Promise<AskResult<PairView>> {
  return askStructured(PAIR_SYSTEM, pairUserMessage(a, b), PAIR_SCHEMA, parsePairView)
}
