// A venue's club rules as members see them (Greg, 2026-12-14): one line per
// rule, as the host typed them (src/lib/venues/club-rules.ts). Shown on the
// calendar's event card (folded), in the Join sheet (open), and on the old
// Book screen's venue sheet.

import { clubRulesLines } from '@/lib/venues/club-rules'

export function ClubRulesList({ rules, className = '' }: { rules: string | null | undefined; className?: string }) {
  const lines = clubRulesLines(rules)
  if (!lines.length) return null
  return (
    <ul className={`list-disc space-y-1 pl-5 text-sm leading-relaxed ${className}`}>
      {lines.map((line, i) => <li key={i}>{line}</li>)}
    </ul>
  )
}

/** Folded under a "Club rules" line; opening it never sets off the card it sits in. */
export function ClubRulesDetails({ rules, venueName }: { rules: string | null | undefined; venueName: string }) {
  if (!clubRulesLines(rules).length) return null
  return (
    // eslint-disable-next-line jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions
    <details className="mt-2 text-green-900" onClick={e => e.stopPropagation()}>
      <summary className="cursor-pointer text-xs font-medium underline decoration-dotted underline-offset-2">
        Club rules at {venueName}
      </summary>
      <ClubRulesList rules={rules} className="mt-1.5" />
    </details>
  )
}
