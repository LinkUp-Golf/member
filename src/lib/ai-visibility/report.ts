// The monthly AI visibility email: how many answers named LinkUp Golf, against
// last month, and each question's result. Pure, so it's tested.

import { escapeHtml } from '@/lib/email/template'
import { summarise, topSources, type CheckRow } from './score'

export interface VisibilityReport {
  subject: string
  html: string
  text: string
}

function change(now: number, before: number | null): string {
  if (before === null) return 'first run'
  if (now === before) return 'same as last month'
  return now > before ? `up from ${before} last month` : `down from ${before} last month`
}

function placeLabel(r: CheckRow): string {
  if (r.error) return `No answer (${r.error})`
  if (!r.mentioned) return 'Not named'
  return r.rank === 1 ? 'Named first' : `Named, ${ordinal(r.rank ?? 0)}`
}

const ordinal = (n: number): string => {
  const s = ['th', 'st', 'nd', 'rd']
  const v = n % 100
  return `${n}${s[(v - 20) % 10] || s[v] || s[0]}`
}

/** `previousNamed` is last run's count of answers that named us, if there was one. */
export function buildVisibilityReport(
  rows: CheckRow[],
  opts: { engine: string; previousNamed: number | null; date: string },
): VisibilityReport {
  const s = summarise(rows)
  const headline = `${opts.engine} named LinkUp Golf in ${s.named} of ${s.answered} answers`
  const subject = `AI visibility: ${headline} (${opts.date})`
  const sources = topSources(rows)

  const lines: string[] = [
    `${headline}: ${change(s.named, opts.previousNamed)}.`,
    `Named first in ${s.firstPlace}. Cited linkup.golf in ${s.cited}.`,
    '',
  ]
  for (const r of rows) {
    lines.push(`- ${r.prompt}`)
    lines.push(`  ${placeLabel(r)}${r.competitors.length ? `. Also named: ${r.competitors.join(', ')}` : ''}${r.linkupCited ? '. Cited linkup.golf' : ''}`)
    if (r.excerpt) lines.push(`  "${r.excerpt}"`)
  }
  if (sources.length) {
    lines.push('', 'Websites the answers cited most (worth being listed on):')
    for (const x of sources) lines.push(`- ${x.host} (${x.count})`)
  }
  const text = lines.join('\n')

  const cell = 'padding:8px 10px;border-bottom:1px solid #e5e7eb;vertical-align:top;font-size:13px;line-height:19px;'
  const rowsHtml = rows.map(r => `
    <tr>
      <td style="${cell}">${escapeHtml(r.prompt)}${r.excerpt ? `<div style="color:#6b7280;margin-top:4px;font-style:italic;">“${escapeHtml(r.excerpt)}”</div>` : ''}</td>
      <td style="${cell}white-space:nowrap;font-weight:600;color:${r.mentioned ? '#166534' : '#9a3412'};">${escapeHtml(placeLabel(r))}${r.linkupCited ? '<div style="font-weight:400;color:#374151;">cited linkup.golf</div>' : ''}</td>
      <td style="${cell}">${escapeHtml(r.competitors.join(', ') || '—')}</td>
    </tr>`).join('')
  const sourcesHtml = sources.length
    ? `<h3 style="font-size:15px;margin:24px 0 6px;">Websites the answers cited most</h3>
       <p style="font-size:13px;color:#6b7280;margin:0 0 6px;">Being listed or mentioned on these is the most direct way into the answers.</p>
       <ul style="font-size:13px;line-height:20px;margin:0;padding-left:18px;">${sources.map(x => `<li>${escapeHtml(x.host)} (${x.count})</li>`).join('')}</ul>`
    : ''

  const html = `<!doctype html><html><body style="margin:0;padding:24px;font-family:Arial,Helvetica,sans-serif;color:#111827;background:#ffffff;">
  <div style="max-width:720px;margin:0 auto;">
    <h2 style="font-size:19px;margin:0 0 6px;">${escapeHtml(headline)}</h2>
    <p style="font-size:14px;margin:0 0 4px;color:#374151;">${escapeHtml(change(s.named, opts.previousNamed))}. Named first in ${s.firstPlace}. Cited linkup.golf in ${s.cited}.</p>
    <p style="font-size:12px;margin:0 0 16px;color:#6b7280;">Each question asked in a fresh conversation with web search on, without mentioning LinkUp Golf. Answers vary from one asking to the next, so watch the trend rather than a single month.</p>
    <table cellpadding="0" cellspacing="0" style="border-collapse:collapse;width:100%;">
      <tr>
        <th align="left" style="${cell}font-size:12px;color:#6b7280;">Question</th>
        <th align="left" style="${cell}font-size:12px;color:#6b7280;">LinkUp Golf</th>
        <th align="left" style="${cell}font-size:12px;color:#6b7280;">Also named</th>
      </tr>${rowsHtml}
    </table>
    ${sourcesHtml}
  </div></body></html>`

  return { subject, html, text }
}
