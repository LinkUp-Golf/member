// Asking Claude to read one member's Curated Introductions answers.
// Server-only. One call per member, and only when the answers changed
// (./store decides). The rules, prompt and checks are in ./rules.
//
// ANTHROPIC_API_KEY unset means no reading: the answers are saved and left
// "pending", and nothing fails for the member.

import Anthropic from '@anthropic-ai/sdk'
import {
  READING_SCHEMA,
  parseReading,
  readingSystemPrompt,
  readingUserMessage,
  type Answers,
  type Category,
  type RawReading,
} from './rules'

export const READING_MODEL = 'claude-opus-5-5'

export const readingEnabled = (): boolean => !!process.env.ANTHROPIC_API_KEY

let _client: Anthropic | null = null
function client(): Anthropic {
  if (!_client) _client = new Anthropic({ timeout: 60_000, maxRetries: 1 })
  return _client
}

export type ReadResult =
  | { ok: true; reading: RawReading; tokens: { input: number; output: number } }
  | { ok: false; reason: string }

export async function askForReading(answers: Answers, categories: readonly Category[]): Promise<ReadResult> {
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
        format: { type: 'json_schema', schema: READING_SCHEMA as unknown as Record<string, unknown> },
      },
      system: readingSystemPrompt(categories),
      messages: [{ role: 'user', content: readingUserMessage(answers) }],
    })

    if (response.stop_reason === 'refusal') return { ok: false, reason: 'refused' }
    if (response.stop_reason === 'max_tokens') return { ok: false, reason: 'too long' }

    const text = response.content
      .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
      .map(b => b.text)
      .join('')
    const reading = parseReading(text)
    if (!reading) return { ok: false, reason: 'unreadable answer' }
    return {
      ok: true,
      reading,
      tokens: { input: response.usage.input_tokens ?? 0, output: response.usage.output_tokens ?? 0 },
    }
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return { ok: false, reason: 'Claude rate limit' }
    if (err instanceof Anthropic.APIError) return { ok: false, reason: `Claude API ${err.status ?? ''}: ${err.message}` }
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }
}
