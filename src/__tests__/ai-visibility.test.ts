import { describe, it, expect } from 'vitest'
import {
  excerptAround,
  hostOf,
  scoreAnswer,
  summarise,
  topSources,
  VISIBILITY_PROMPTS,
  type CheckRow,
} from '@/lib/ai-visibility/score'
import { buildVisibilityReport } from '@/lib/ai-visibility/report'

const src = (url: string, cited = true) => ({ url, cited })

describe('scoreAnswer', () => {
  it('finds LinkUp Golf and ranks it among the competitors named before it', () => {
    const text = 'Options include MulliGolf, a social league. LinkUp Golf is a curated business community. SparkGolf also runs events.'
    const r = scoreAnswer(text, [])
    expect(r.mentioned).toBe(true)
    expect(r.rank).toBe(2)
    expect(r.competitors).toEqual(['MulliGolf', 'SparkGolf'])
    expect(r.excerpt).toBe('LinkUp Golf is a curated business community.')
  })

  it('ranks first when named before everyone', () => {
    expect(scoreAnswer('LinkUp Golf, then SparkGolf.', []).rank).toBe(1)
  })

  it('reads "Linkup", "Link Up" and linkup.golf as us', () => {
    expect(scoreAnswer('Try Link Up for golf.', []).mentioned).toBe(true)
    expect(scoreAnswer('See linkup.golf for details.', []).mentioned).toBe(true)
  })

  it('records not named, with no rank or excerpt', () => {
    const r = scoreAnswer('Join a municipal league or SparkGolf.', [])
    expect(r).toMatchObject({ mentioned: false, rank: null, excerpt: null, competitors: ['SparkGolf'] })
  })

  it('tells a cited linkup.golf page from one the search only returned', () => {
    const cited = scoreAnswer('LinkUp Golf.', [src('https://www.linkup.golf/join'), src('https://reddit.com/r/sandiego')])
    expect(cited.linkupCited).toBe(true)
    expect(cited.sources).toEqual(['linkup.golf', 'reddit.com'])

    const searched = scoreAnswer('Nothing here.', [src('https://linkup.golf/', false), src('https://meetup.com/x')])
    expect(searched.linkupCited).toBe(false)
    expect(searched.linkupSearched).toBe(true)
    expect(searched.sources).toEqual(['meetup.com'])
  })
})

describe('helpers', () => {
  it('hostOf drops www and survives junk', () => {
    expect(hostOf('https://WWW.Example.com/a')).toBe('example.com')
    expect(hostOf('not a url')).toBeNull()
  })

  it('excerptAround keeps one sentence and trims long ones', () => {
    const text = 'First sentence. Second names LinkUp Golf here. Third.'
    expect(excerptAround(text, text.indexOf('LinkUp'))).toBe('Second names LinkUp Golf here.')
    const long = `LinkUp ${'word '.repeat(200)}.`
    expect(excerptAround(long, 0, 50).length).toBe(50)
  })

  it('asks ten fixed questions, none naming LinkUp', () => {
    expect(VISIBILITY_PROMPTS).toHaveLength(10)
    for (const p of VISIBILITY_PROMPTS) expect(p).not.toMatch(/link\s?up/i)
  })
})

const row = (over: Partial<CheckRow>): CheckRow => ({
  prompt: 'Q', error: null, mentioned: false, rank: null, competitors: [],
  linkupCited: false, linkupSearched: false, sources: [], excerpt: null, ...over,
})

describe('summary and report', () => {
  const rows = [
    row({ prompt: 'A', mentioned: true, rank: 1, linkupCited: true, sources: ['linkup.golf', 'reddit.com'], excerpt: 'LinkUp Golf is great.' }),
    row({ prompt: 'B', mentioned: true, rank: 2, competitors: ['MulliGolf'], sources: ['reddit.com'] }),
    row({ prompt: 'C' }),
    row({ prompt: 'D', error: 'Claude rate limit' }),
  ]

  it('counts only answers that came back', () => {
    expect(summarise(rows)).toEqual({ named: 2, answered: 3, cited: 1, firstPlace: 1 })
  })

  it('lists the most-cited websites first', () => {
    expect(topSources(rows)).toEqual([{ host: 'reddit.com', count: 2 }, { host: 'linkup.golf', count: 1 }])
  })

  it('compares with last month and escapes what the answers said', () => {
    const report = buildVisibilityReport(
      [...rows, row({ prompt: '<b>x</b>', mentioned: true, rank: 1, excerpt: '<script>' })],
      { engine: 'Claude', previousNamed: 1, date: '2027-01-01' },
    )
    expect(report.subject).toBe('AI visibility: Claude named LinkUp Golf in 3 of 4 answers (2027-01-01)')
    expect(report.text).toContain('up from 1 last month')
    expect(report.text).toContain('Named, 2nd. Also named: MulliGolf')
    expect(report.text).toContain('No answer (Claude rate limit)')
    expect(report.html).not.toContain('<script>')
    expect(report.html).toContain('&lt;b&gt;x&lt;/b&gt;')
  })

  it('says first run when there is nothing to compare with', () => {
    expect(buildVisibilityReport(rows, { engine: 'Claude', previousNamed: null, date: 'd' }).text).toContain('first run')
  })
})
