'use client'

// The community (location) filter on the calendar, the member directory and
// /book.
//
// Greg (2026-12-05): the app opens on the member's own community, and this
// switches to another, one at a time (useCommunity, shared by every screen).
// While there's one community it's shown greyed out and filters nothing.
//
// Communities come from GET /api/communities. None (not migrated, or the read
// failed) renders nothing.

import { useCommunity } from '@/hooks/useCommunity'

export default function CommunityFilter({ layout = 'section' }: { layout?: 'section' | 'inline' }) {
  const { communities, selected, enabled, select } = useCommunity()

  if (communities.length === 0) return null

  const hint = enabled ? null : 'More communities coming soon'

  const chips = (
    <div className="flex flex-wrap gap-2" role="group" aria-label="Community">
      {communities.map(c => {
        const on = enabled ? c.id === selected : true
        return (
          <button
            key={c.id}
            type="button"
            disabled={!enabled}
            aria-pressed={on}
            title={hint ?? undefined}
            onClick={() => select(c.id)}
            className={`chip ${on ? 'active' : ''} disabled:opacity-50 disabled:cursor-not-allowed`}
          >
            {c.name}
          </button>
        )
      })}
    </div>
  )

  if (layout === 'inline') {
    return (
      <div className="flex items-center gap-2.5">
        <span className="text-xs font-semibold" style={{ color: 'rgba(0,38,105,0.45)' }}>
          Community
        </span>
        {chips}
        {hint && (
          <span className="text-xs" style={{ color: 'rgba(0,38,105,0.35)' }}>
            {hint}
          </span>
        )}
      </div>
    )
  }

  return (
    <div className="mb-6">
      <p className="text-xs font-semibold mb-2.5" style={{ color: 'rgba(0,38,105,0.45)' }}>
        Community
      </p>
      {chips}
      {hint && (
        <p className="text-xs mt-2" style={{ color: 'rgba(0,38,105,0.4)' }}>
          {hint}
        </p>
      )}
    </div>
  )
}
