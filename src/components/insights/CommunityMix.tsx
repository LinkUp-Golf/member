'use client'

// The Community Mix widget: a community's members against the mix planned for
// it. Rules and wording of the statuses: src/lib/insights/mix.ts.
//
// Each slot is one bar: members now against the target, with a tick at the
// number the plan's share gives the members placed so far — the balance mark.
// Status is a label as well as a colour, never colour alone.

import { useState } from 'react'
import { cn } from '@/lib/utils'
import type { Mix, SlotResult, SlotStatus, Level, Stage } from '@/lib/insights/mix'
import type { InsightsCommunity } from './types'

const STATUS: Record<SlotStatus, { label: string; icon: string; pill: string; bar: string }> = {
  under:    { label: 'Recruit',          icon: '↑', pill: 'bg-green-50 text-green-800',   bar: 'bg-green-600' },
  balanced: { label: 'Balanced',         icon: '✓', pill: 'bg-emerald-50 text-emerald-700', bar: 'bg-green-600' },
  over:     { label: 'Heavy',            icon: '▲', pill: 'bg-amber-50 text-amber-800',   bar: 'bg-amber-500' },
  stop:     { label: 'Stop recruiting',  icon: '✕', pill: 'bg-red-50 text-red-700',       bar: 'bg-red-500' },
}

export function StatusPill({ status }: { status: SlotStatus }) {
  const s = STATUS[status]
  return (
    <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap', s.pill)}>
      <span aria-hidden>{s.icon}</span>{s.label}
    </span>
  )
}

const one = (n: number) => (Math.round(n * 10) / 10).toString()

export interface TargetEdit { target: number; watch: 'none' | 'strict' }

export default function CommunityMix({
  community, mix, levels, stages, isAdmin, editing, edits, onEdit, onShowClassifying,
}: {
  community: InsightsCommunity
  mix: Mix
  levels: { value: Level; label: string; hint: string }[]
  stages: { value: Stage; label: string }[]
  isAdmin: boolean
  editing: boolean
  edits: Record<string, TargetEdit>
  onEdit: (slotId: string, edit: TargetEdit) => void
  onShowClassifying: () => void
}) {
  const { totals } = mix
  return (
    <div className="space-y-5">
      {/* Headline numbers */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
        <Stat label="Members" value={totals.members} />
        <Stat label="Placed in a slot" value={totals.placed} />
        <Stat label="Planned slots" value={totals.target} />
        <Stat
          label="Need classifying"
          value={totals.needsClassifying}
          tone={totals.needsClassifying > 0 ? 'warn' : undefined}
          onClick={isAdmin && totals.needsClassifying > 0 ? onShowClassifying : undefined}
        />
      </div>

      {totals.needsClassifying > 0 && (
        <p className="text-xs text-gray-500">
          Only classified members are counted below, so the mix fills in as members are classified.
        </p>
      )}

      <div className="grid gap-4 lg:grid-cols-2">
        <RecruitNext slots={mix.recruitNext} />
        <div className="space-y-4">
          <LevelBar mix={mix} levels={levels} community={community} />
          <StageBar mix={mix} stages={stages} />
        </div>
      </div>

      {/* Slots by category */}
      <div className="grid gap-4 lg:grid-cols-2">
        {mix.categories.map(c => (
          <section key={c.name} className="rounded-2xl border border-gray-100 bg-white p-4 sm:p-5 shadow-sm">
            <div className="flex items-baseline justify-between gap-3 mb-3">
              <h3 className="text-sm font-semibold text-gray-900">{c.name}</h3>
              <span className="text-xs text-gray-500 tabular-nums">{c.actual} of {c.target}</span>
            </div>
            <ul className="space-y-3">
              {c.slots.map(s => (
                <SlotRow
                  key={s.id}
                  slot={s}
                  editing={editing && isAdmin}
                  edit={edits[s.id] ?? { target: s.target, watch: s.watch }}
                  onEdit={e => onEdit(s.id, e)}
                />
              ))}
            </ul>
          </section>
        ))}
      </div>
    </div>
  )
}

function Stat({ label, value, tone, onClick }: { label: string; value: number; tone?: 'warn'; onClick?: () => void }) {
  const body = (
    <>
      <div className={cn('text-2xl font-semibold tabular-nums', tone === 'warn' ? 'text-amber-700' : 'text-gray-900')}>{value}</div>
      <div className="text-xs text-gray-500 mt-0.5">{label}</div>
    </>
  )
  const cls = 'rounded-2xl border border-gray-100 bg-white px-4 py-3 shadow-sm text-left'
  return onClick
    ? <button type="button" onClick={onClick} className={cn(cls, 'hover:border-amber-300')}>{body}</button>
    : <div className={cls}>{body}</div>
}

function SlotRow({ slot, editing, edit, onEdit }: {
  slot: SlotResult
  editing: boolean
  edit: TargetEdit
  onEdit: (e: TargetEdit) => void
}) {
  const scale = Math.max(slot.target, slot.actual, 1)
  const fill = Math.min(100, (slot.actual / scale) * 100)
  const tick = Math.min(100, (slot.expected / scale) * 100)
  const s = STATUS[slot.status]
  const tip = `${slot.name}: ${slot.actual} member${slot.actual === 1 ? '' : 's'}, target ${slot.target}. `
    + `At today's size the plan gives this slot about ${one(slot.expected)}.`

  return (
    <li title={tip}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-sm text-gray-800 min-w-0 truncate">
          {slot.name}
          {slot.watch === 'strict' && <span className="ml-1.5 text-[10px] font-semibold uppercase tracking-wide text-red-600">Watch</span>}
        </span>
        <div className="flex items-center gap-2 flex-shrink-0">
          {editing ? (
            <>
              <label className="flex items-center gap-1 text-[11px] text-gray-500">
                <input
                  type="checkbox"
                  checked={edit.watch === 'strict'}
                  onChange={e => onEdit({ ...edit, watch: e.target.checked ? 'strict' : 'none' })}
                />
                Watch
              </label>
              <input
                type="number"
                min={0}
                aria-label={`Target for ${slot.name}`}
                value={edit.target}
                onChange={e => onEdit({ ...edit, target: Math.max(0, Math.floor(Number(e.target.value) || 0)) })}
                className="w-16 rounded-lg border border-gray-200 px-2 py-1 text-sm tabular-nums"
              />
            </>
          ) : (
            <>
              <span className="text-xs text-gray-600 tabular-nums">{slot.actual} / {slot.target}</span>
              <StatusPill status={slot.status} />
            </>
          )}
        </div>
      </div>
      <div className="relative mt-1.5 h-2 rounded-full bg-gray-100">
        <div className={cn('absolute inset-y-0 left-0 rounded-full', s.bar)} style={{ width: `${fill}%` }} />
        {slot.expected > 0 && (
          <div className="absolute -top-0.5 -bottom-0.5 w-0.5 bg-gray-700" style={{ left: `calc(${tick}% - 1px)` }} aria-hidden />
        )}
      </div>
    </li>
  )
}

function RecruitNext({ slots }: { slots: SlotResult[] }) {
  return (
    <section className="rounded-2xl border border-gray-100 bg-white p-4 sm:p-5 shadow-sm">
      <h3 className="text-sm font-semibold text-gray-900">Recruit next</h3>
      <p className="text-xs text-gray-500 mt-0.5">The slots furthest behind their share of the plan. Watch-list slots are never listed.</p>
      {slots.length === 0 ? (
        <p className="mt-4 text-sm text-gray-500">Nothing is badly behind. Classify more members to sharpen this list.</p>
      ) : (
        <ol className="mt-3 space-y-2">
          {slots.map((s, i) => (
            <li key={s.id} className="flex items-center justify-between gap-3 rounded-xl bg-gray-50 px-3 py-2">
              <span className="text-sm text-gray-800 min-w-0">
                <span className="text-gray-400 tabular-nums mr-2">{i + 1}</span>
                {s.name}
                <span className="block text-[11px] text-gray-500 ml-5">{s.category}</span>
              </span>
              <span className="text-xs text-gray-600 tabular-nums flex-shrink-0">{s.actual} of {s.target}</span>
            </li>
          ))}
        </ol>
      )}
    </section>
  )
}

/** One stacked bar of shares, ordered dark to light, every segment named below it. */
function ShareBar({ parts }: { parts: { key: string; label: string; percent: number; count: number; shade: string }[] }) {
  return (
    <>
      <div className="mt-3 flex h-3 w-full gap-0.5 overflow-hidden rounded-full bg-gray-100">
        {parts.filter(p => p.percent > 0).map(p => (
          <div key={p.key} className={p.shade} style={{ width: `${p.percent}%` }} title={`${p.label}: ${p.count} (${p.percent}%)`} />
        ))}
      </div>
      <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        {parts.map(p => (
          <li key={p.key} className="flex items-center gap-1.5 text-xs text-gray-700">
            <span className={cn('h-2.5 w-2.5 rounded-sm', p.shade)} aria-hidden />
            {p.label} <span className="tabular-nums text-gray-500">{p.count} · {p.percent}%</span>
          </li>
        ))}
      </ul>
    </>
  )
}

const LEVEL_SHADES: Record<Level, string> = {
  decision_maker: 'bg-green-900',
  senior_leader: 'bg-green-400',
  advisor: 'bg-green-200',
}
const STAGE_SHADES: Record<Stage, string> = {
  startup: 'bg-green-200',
  established: 'bg-green-600',
  enterprise: 'bg-green-900',
}

function LevelBar({ mix, levels, community }: {
  mix: Mix
  levels: { value: Level; label: string }[]
  community: InsightsCommunity
}) {
  const { level } = mix
  return (
    <section className="rounded-2xl border border-gray-100 bg-white p-4 sm:p-5 shadow-sm">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-semibold text-gray-900">Decision-makers</h3>
        {level.status === 'low' && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">▲ Below {community.decisionMakerMin}%</span>}
        {level.status === 'ok' && <span className="rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700">✓ At least {community.decisionMakerMin}%</span>}
      </div>
      <p className="text-xs text-gray-500 mt-0.5">Owners, founders, C-suite and investors should be the majority.</p>
      {level.known === 0 ? (
        <p className="mt-3 text-sm text-gray-500">No member has a level yet.</p>
      ) : (
        <ShareBar parts={levels.map(l => ({ key: l.value, label: l.label, shade: LEVEL_SHADES[l.value], ...level.shares[l.value] }))} />
      )}
    </section>
  )
}

function StageBar({ mix, stages }: { mix: Mix; stages: { value: Stage; label: string }[] }) {
  const { stage } = mix
  const heavy = [stage.startupHeavy && `startups (over ${stage.startupMax}%)`, stage.enterpriseHeavy && `large enterprises (over ${stage.enterpriseMax}%)`].filter(Boolean)
  return (
    <section className="rounded-2xl border border-gray-100 bg-white p-4 sm:p-5 shadow-sm">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className="text-sm font-semibold text-gray-900">Company stage</h3>
        {heavy.length > 0 && <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[11px] font-semibold text-amber-800">▲ Heavy</span>}
      </div>
      <p className="text-xs text-gray-500 mt-0.5">
        {heavy.length > 0 ? `Too many ${heavy.join(' and ')}.` : 'Not too many startups, not too many large-enterprise executives.'}
      </p>
      {stage.known === 0 ? (
        <p className="mt-3 text-sm text-gray-500">No member has a company stage yet.</p>
      ) : (
        <ShareBar parts={stages.map(s => ({ key: s.value, label: s.label, shade: STAGE_SHADES[s.value], ...stage.shares[s.value] }))} />
      )}
    </section>
  )
}

export function useTargetEdits() {
  const [edits, setEdits] = useState<Record<string, TargetEdit>>({})
  return {
    edits,
    setEdit: (id: string, e: TargetEdit) => setEdits(prev => ({ ...prev, [id]: e })),
    reset: () => setEdits({}),
  }
}
