// Asking Claude one benchmark question, with web search on, the way a person
// using Claude with search would get an answer. Server-only.
//
// No system prompt and no location: the questions name the place themselves,
// and anything we add would make the answer less like the one a stranger gets.
// Results through the API are close to the Claude app's, not identical.

import Anthropic from '@anthropic-ai/sdk'
import type { AnswerSource } from './score'

export const VISIBILITY_MODEL = 'claude-opus-5-5'

export const visibilityEnabled = (): boolean => !!process.env.ANTHROPIC_API_KEY

let _client: Anthropic | null = null
function client(): Anthropic {
  if (!_client) _client = new Anthropic({ timeout: 240_000, maxRetries: 1 })
  return _client
}

export type AskResult =
  | { ok: true; text: string; sources: AnswerSource[] }
  | { ok: false; reason: string }

// A server-tool turn can stop with pause_turn; resent as is, it carries on.
const MAX_CONTINUATIONS = 3

export async function askWithSearch(prompt: string): Promise<AskResult> {
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: 'user', content: prompt }]
  const content: Anthropic.Beta.BetaContentBlock[] = []

  try {
    for (let turn = 0; turn <= MAX_CONTINUATIONS; turn++) {
      const response = await client().beta.messages.create({
        model: VISIBILITY_MODEL,
        max_tokens: 16000,
        betas: ['server-side-fallback-2026-07-01'],
        fallbacks: 'default',
        output_config: { effort: 'medium' },
        tools: [{ type: 'web_search_20260209', name: 'web_search', max_uses: 5 }],
        messages,
      })
      content.push(...response.content)

      if (response.stop_reason === 'refusal') return { ok: false, reason: 'refused' }
      if (response.stop_reason !== 'pause_turn') break
      messages.push({ role: 'assistant', content: response.content })
    }
  } catch (err) {
    if (err instanceof Anthropic.RateLimitError) return { ok: false, reason: 'Claude rate limit' }
    if (err instanceof Anthropic.APIError) return { ok: false, reason: `Claude API ${err.status ?? ''}: ${err.message}` }
    return { ok: false, reason: err instanceof Error ? err.message : String(err) }
  }

  const text = content
    .filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text')
    .map(b => b.text)
    .join('')
    .trim()
  if (!text) return { ok: false, reason: 'empty answer' }

  // Sources: what the answer cites first, then whatever else the searches
  // returned. The cited ones are what it leaned on; both are worth knowing.
  const sources: AnswerSource[] = []
  const seen = new Set<string>()
  const add = (url: string | undefined, title: string | null | undefined, cited: boolean) => {
    if (!url || seen.has(url)) return
    seen.add(url)
    sources.push({ url, title: title ?? undefined, cited })
  }
  for (const block of content) {
    if (block.type !== 'text') continue
    for (const c of block.citations ?? []) {
      if (c.type === 'web_search_result_location') add(c.url, c.title, true)
    }
  }
  for (const block of content) {
    if (block.type !== 'web_search_tool_result' || !Array.isArray(block.content)) continue
    for (const r of block.content) add(r.url, r.title, false)
  }

  return { ok: true, text, sources }
}
