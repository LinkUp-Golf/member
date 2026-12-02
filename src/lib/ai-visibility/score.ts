// The AI visibility benchmark (Greg, 2026-12-02). Once a month the app asks an
// AI assistant the questions a prospective member would ask, without naming
// LinkUp Golf, and records whether LinkUp Golf comes up, how high, beside whom,
// and which websites the answer leaned on. It began when a new member found
// LinkUp through ChatGPT: this is how we see whether the website and press
// work moves those answers.
//
// Pure: the questions, and reading an answer. The call is ./ask.ts, the run
// is /api/cron/ai-visibility.

/** Asked word for word, each in a fresh conversation. Change with care: a new
 *  wording starts a new series, and month-on-month is the point. */
export const VISIBILITY_PROMPTS: readonly string[] = [
  'I just moved to San Diego. How can I meet people through golf?',
  'What are the best golf networking groups in San Diego?',
  'How can I meet business owners through golf in San Diego?',
  'What are the best business networking communities in Carlsbad?',
  'Where can I find regular golf playing partners in North County San Diego?',
  'Are there golf communities for business executives in San Diego?',
  'How can I play premium golf courses in San Diego without joining a private club?',
  'What are the best alternatives to traditional business networking in San Diego?',
  'Are there golf groups in San Diego that focus on relationships rather than competition?',
  'Compare golf networking communities in San Diego.',
]

/** The others named beside us when the new member asked ChatGPT. Add names as
 *  the reports show them. */
export const COMPETITORS: readonly { name: string; pattern: RegExp }[] = [
  { name: 'MulliGolf', pattern: /\bmulli\s?golf\b/i },
  { name: 'SparkGolf', pattern: /\bspark\s?golf\b/i },
]

// "LinkUp" alone is also a job-search company, but these answers are all about
// golf in San Diego, so any LinkUp in them is us.
const LINKUP = /\blink[\s-]?up\b/i

export interface AnswerSource {
  url: string
  title?: string
  /** Cited in the answer, rather than only returned by a search. */
  cited: boolean
}

export interface VisibilityResult {
  mentioned: boolean
  /** 1 = named before every competitor; null when not named. */
  rank: number | null
  competitors: string[]
  /** The answer cited a page on linkup.golf. */
  linkupCited: boolean
  /** A page on linkup.golf came up in its searches, cited or not. */
  linkupSearched: boolean
  /** Hostnames the answer cited, first seen first. */
  sources: string[]
  /** The sentence that names LinkUp Golf, to judge whether it's described right. */
  excerpt: string | null
}

export function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, '').toLowerCase()
  } catch {
    return null
  }
}

const isLinkUpHost = (host: string): boolean => host === 'linkup.golf' || host.endsWith('.linkup.golf')

/** The sentence around the first mention, trimmed to something an email can carry. */
export function excerptAround(text: string, index: number, max = 320): string {
  const before = text.slice(0, index)
  const start = Math.max(
    before.lastIndexOf('\n') + 1,
    ...['. ', '! ', '? '].map(p => {
      const at = before.lastIndexOf(p)
      return at === -1 ? 0 : at + 2
    }),
  )
  const rest = text.slice(index)
  const endMatch = rest.search(/[.!?](\s|$)|\n/)
  const end = endMatch === -1 ? text.length : index + endMatch + 1
  const sentence = text.slice(start, end).replace(/\s+/g, ' ').replace(/[*_#>]/g, '').trim()
  return sentence.length > max ? `${sentence.slice(0, max - 1).trimEnd()}…` : sentence
}

export function scoreAnswer(text: string, sources: AnswerSource[]): VisibilityResult {
  const hosts: string[] = []
  let linkupSearched = false
  for (const s of sources) {
    const host = hostOf(s.url)
    if (!host) continue
    if (isLinkUpHost(host)) linkupSearched = true
    if (s.cited && !hosts.includes(host)) hosts.push(host)
  }
  const linkupCited = hosts.some(isLinkUpHost)

  const found = COMPETITORS
    .map(c => ({ name: c.name, at: text.search(c.pattern) }))
    .filter(c => c.at !== -1)
  const linkupAt = text.search(LINKUP)
  const mentioned = linkupAt !== -1

  return {
    mentioned,
    rank: mentioned ? 1 + found.filter(c => c.at < linkupAt).length : null,
    competitors: found.sort((a, b) => a.at - b.at).map(c => c.name),
    linkupCited,
    linkupSearched,
    sources: hosts,
    excerpt: mentioned ? excerptAround(text, linkupAt) : null,
  }
}

export interface CheckRow extends VisibilityResult {
  prompt: string
  error: string | null
}

/** "4 of 10": answers that named us, out of the ones that came back. */
export function summarise(rows: CheckRow[]): { named: number; answered: number; cited: number; firstPlace: number } {
  const answered = rows.filter(r => !r.error)
  return {
    named: answered.filter(r => r.mentioned).length,
    answered: answered.length,
    cited: answered.filter(r => r.linkupCited).length,
    firstPlace: answered.filter(r => r.rank === 1).length,
  }
}

/** Hostnames cited across the run, most used first: where to get listed. */
export function topSources(rows: CheckRow[], limit = 10): { host: string; count: number }[] {
  const counts = new Map<string, number>()
  for (const r of rows) for (const h of r.sources) counts.set(h, (counts.get(h) ?? 0) + 1)
  return [...counts.entries()]
    .map(([host, count]) => ({ host, count }))
    .sort((a, b) => b.count - a.count || a.host.localeCompare(b.host))
    .slice(0, limit)
}
