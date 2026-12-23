'use client'

// The revenue screen's contents: headline numbers, month by month, the days
// members are charged, and who isn't paying. Rules: src/lib/revenue/rules.ts.

import { useState, type ReactNode } from 'react'
import { cn } from '@/lib/utils'
import { toCsv } from '@/lib/csv'
import type { LoadedReport } from '@/lib/revenue/load'
import {
  DECISIONS, DECISION_LABEL, LEAK_GROUPS, dollars, isDecision,
  type ChargeDay, type Decision, type LeakRow,
} from '@/lib/revenue/rules'

type Group = (typeof LEAK_GROUPS)[number]['key']

const HINT: Record<Group, string> = {
  failing: 'Contact these members first. Stripe cancels a membership when the card keeps failing.',
  lostToCard: 'They may not have meant to leave.',
  paused: 'Stripe still calls these active, but nothing is charged.',
  noSubscription: 'They have a member tag in GHL and nothing in Stripe. Mark the ones that are right, and they leave this list.',
  freeMonths: 'First months free are listed too. Check anyone billed $0 more than once.',
  hostsCharged: 'Hosting comes with free membership.',
  discounts: 'The forecast counts their full price.',
  settled: 'Marked free, or paying another way.',
}
/** Money that isn't coming in. The other lists are things to check. */
const LEAKS: Group[] = ['failing', 'lostToCard', 'paused', 'noSubscription']

const monthName = (month: string, style: 'long' | 'short' = 'long') =>
  new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', month: style, year: 'numeric' }).format(new Date(`${month}-01T00:00:00Z`))
const people = (n: number) => `${n} ${n === 1 ? 'member' : 'members'}`
const sum = (rows: LeakRow[]) => rows.reduce((s, r) => s + r.monthly, 0)

export default function RevenueReportView({ report, onDecide }: {
  report: LoadedReport
  onDecide: (memberId: string, decision: Decision | null) => Promise<void>
}) {
  const { leakage, forecast } = report
  const [thisMonth, nextMonth] = forecast
  const leaking = LEAKS.reduce((s, k) => s + sum(leakage[k]), 0)

  return (
    <div className="space-y-6">
      {!report.live && (
        <p className="rounded-xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
          This is Stripe&rsquo;s test account, so these aren&rsquo;t real members or real money.
        </p>
      )}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        {thisMonth && (
          <Stat label={monthName(thisMonth.month)} value={dollars(thisMonth.total)}
            note={`${dollars(thisMonth.collected)} in, ${dollars(thisMonth.toCome)} to come`} />
        )}
        {nextMonth && <Stat label={monthName(nextMonth.month)} value={dollars(nextMonth.total)} note={`${nextMonth.charges} charges expected`} />}
        <Stat label="Paying members" value={String(report.paying)} note={`${dollars(report.perMonth)} in a normal month`} />
        <Stat label="Not coming in" value={dollars(leaking)} note="a month, from the lists below" tone={leaking > 0 ? 'warn' : undefined} />
      </div>

      <div className="grid gap-4 xl:grid-cols-2">
        <Months report={report} />
        <Days days={report.days} />
      </div>

      <section className="space-y-3">
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <h2 className="text-lg font-semibold text-gray-900">Who isn&rsquo;t paying</h2>
            <p className="text-sm text-gray-500">
              {leakage.freeHosts} {leakage.freeHosts === 1 ? 'host has' : 'hosts have'} free membership and {leakage.freeHosts === 1 ? 'isn’t' : 'aren’t'} counted.
            </p>
          </div>
          <button type="button" onClick={() => download(report)} className="rounded-lg border border-gray-200 bg-white px-3 py-2 text-sm text-gray-700 hover:border-gray-400">
            Download CSV
          </button>
        </div>
        {LEAK_GROUPS.filter(g => leakage[g.key].length > 0).map(g => (
          <LeakList
            key={g.key}
            label={g.label}
            hint={HINT[g.key]}
            rows={leakage[g.key]}
            urgent={g.key === 'failing'}
            total={LEAKS.includes(g.key) ? sum(leakage[g.key]) : null}
            startOpen={LEAKS.includes(g.key)}
            onDecide={report.canDecide ? onDecide : undefined}
          />
        ))}
      </section>
    </div>
  )
}

function Card({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl border border-gray-100 bg-white p-4 sm:p-5 shadow-sm">
      <h2 className="text-sm font-semibold text-gray-900">{title}</h2>
      {hint && <p className="mt-0.5 text-xs text-gray-500">{hint}</p>}
      <div className="mt-4">{children}</div>
    </section>
  )
}

function Stat({ label, value, note, tone }: { label: string; value: string; note: string; tone?: 'warn' }) {
  return (
    <div className={cn('rounded-2xl border bg-white p-4 shadow-sm', tone === 'warn' ? 'border-amber-200' : 'border-gray-100')}>
      <div className="text-xs text-gray-500">{label}</div>
      <div className="mt-1 text-2xl font-semibold tabular-nums text-gray-900">{value}</div>
      <div className="mt-0.5 text-xs text-gray-500">{note}</div>
    </div>
  )
}

// One scale for every month: solid is money in, pale is money expected.
function Months({ report }: { report: LoadedReport }) {
  const rows = [
    ...report.past.map(p => ({ month: p.month, collected: p.amount, toCome: 0, note: p.forecast === null ? null : `forecast ${dollars(p.forecast)}` })),
    ...report.forecast.map(f => ({ month: f.month, collected: f.collected, toCome: f.toCome, note: null })),
  ]
  const max = Math.max(1, ...rows.map(r => r.collected + r.toCome))
  return (
    <Card title="Month by month" hint="The forecast counts today’s paying members. It doesn’t guess who will join or leave.">
      <div className="mb-3 flex gap-4 text-xs text-gray-600">
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-green-700" />Collected</span>
        <span className="flex items-center gap-1.5"><span className="h-2.5 w-2.5 rounded-sm bg-green-200" />Expected</span>
      </div>
      <ul className="space-y-2">
        {rows.map(r => (
          <li key={r.month} className="grid grid-cols-[4.75rem_1fr_auto] items-center gap-3 text-sm">
            <span className="text-gray-600">{monthName(r.month, 'short')}</span>
            <span className="flex h-4 gap-px" aria-hidden>
              <span className="rounded-sm bg-green-700" style={{ width: `${(r.collected / max) * 100}%` }} />
              <span className="rounded-sm bg-green-200" style={{ width: `${(r.toCome / max) * 100}%` }} />
            </span>
            <span className="text-right tabular-nums text-gray-900">
              {dollars(r.collected + r.toCome)}
              {r.note && <span className="block text-[11px] text-gray-500">{r.note}</span>}
            </span>
          </li>
        ))}
      </ul>
    </Card>
  )
}

const DAY_SHADE = ['bg-gray-50 text-gray-400', 'bg-green-100 text-green-900', 'bg-green-300 text-green-950', 'bg-green-700 text-white']

function Days({ days }: { days: ChargeDay[] }) {
  const busiest = days.reduce((a, b) => (b.names.length > a.names.length ? b : a))
  const [picked, setPicked] = useState(busiest.day)
  const max = Math.max(1, busiest.names.length)
  const day = days[picked - 1]
  return (
    <Card title="Days members are charged" hint="Tap a day to see who. In shorter months, the 29th to 31st are charged on the last day.">
      <div className="grid grid-cols-7 gap-1.5">
        {days.map(d => (
          <button
            key={d.day}
            type="button"
            onClick={() => setPicked(d.day)}
            aria-pressed={d.day === picked}
            aria-label={`Day ${d.day}: ${people(d.names.length)}, ${dollars(d.amount)}`}
            className={cn(
              'flex h-12 flex-col items-center justify-center rounded-lg leading-tight',
              DAY_SHADE[d.names.length === 0 ? 0 : Math.ceil((d.names.length / max) * 3)],
              d.day === picked && 'ring-2 ring-green-900 ring-offset-1',
            )}
          >
            <span className="text-[11px]">{d.day}</span>
            <span className="text-xs font-semibold tabular-nums">{d.amount ? dollars(d.amount) : '–'}</span>
          </button>
        ))}
      </div>
      {day && (
        <p className="mt-4 text-sm text-gray-700" aria-live="polite">
          <span className="font-semibold">Day {day.day}: {people(day.names.length)}, {dollars(day.amount)}.</span>{' '}
          {day.names.join(', ')}
        </p>
      )}
    </Card>
  )
}

function LeakList({ label, hint, rows, urgent, total, startOpen, onDecide }: {
  label: string
  hint: string
  rows: LeakRow[]
  urgent: boolean
  total: number | null
  startOpen: boolean
  onDecide?: (memberId: string, decision: Decision | null) => Promise<void>
}) {
  const [saving, setSaving] = useState<string | null>(null)
  async function choose(memberId: string, value: string) {
    setSaving(memberId)
    await onDecide?.(memberId, isDecision(value) ? value : null)
    setSaving(null)
  }
  return (
    <details open={startOpen} className={cn('rounded-2xl border bg-white shadow-sm', urgent ? 'border-red-300' : 'border-gray-100')}>
      <summary className="cursor-pointer px-4 py-3 sm:px-5">
        <span className={cn('text-sm font-semibold', urgent ? 'text-red-700' : 'text-gray-900')}>{label}</span>
        <span className="ml-2 text-sm tabular-nums text-gray-500">
          {people(rows.length)}{total !== null && `, ${dollars(total)} a month`}
        </span>
      </summary>
      <div className="border-t border-gray-100 px-4 pb-3 sm:px-5">
        <p className="py-3 text-xs text-gray-500">{hint}</p>
        <ul className="divide-y divide-gray-100">
          {rows.map(r => (
            <li key={r.key} className="flex flex-wrap items-center gap-x-4 gap-y-2 py-2.5 text-sm">
              <div className="min-w-0 flex-1 basis-56">
                <div className="font-medium text-gray-900">{r.name}</div>
                {r.email && r.email !== r.name && <div className="truncate text-xs text-gray-500">{r.email}</div>}
              </div>
              <div className="flex-[2] basis-64 text-gray-600">{r.detail}</div>
              {r.memberId ? (
                <select
                  value={r.decision ?? ''}
                  onChange={e => void choose(r.memberId as string, e.target.value)}
                  disabled={!onDecide || saving === r.memberId}
                  aria-label={`Decision for ${r.name}`}
                  className="rounded-lg border border-gray-200 bg-white px-2 py-1.5 text-sm disabled:opacity-50"
                >
                  <option value="">Not decided</option>
                  {DECISIONS.map(d => <option key={d} value={d}>{DECISION_LABEL[d]}</option>)}
                </select>
              ) : (
                <span className={cn('rounded-full px-2 py-0.5 text-xs', r.hasAccess ? 'bg-amber-50 text-amber-800' : 'bg-gray-100 text-gray-600')}>
                  {r.hasAccess ? 'Has member access' : 'No member access'}
                </span>
              )}
            </li>
          ))}
        </ul>
      </div>
    </details>
  )
}

/** A name starting with = + - or @ would run as a formula when the file is opened. */
const cell = (v: string) => (/^[=+\-@\t]/.test(v) ? `'${v}` : v)

function download(report: LoadedReport) {
  const csv = toCsv(
    ['List', 'Name', 'Email', 'Per month', 'What happened', 'Member access', 'Decision'],
    LEAK_GROUPS.flatMap(g => report.leakage[g.key].map(r => [
      g.label, cell(r.name), cell(r.email ?? ''), (r.monthly / 100).toFixed(2), cell(r.detail),
      r.hasAccess ? 'Yes' : 'No', r.decision ? DECISION_LABEL[r.decision] : '',
    ])),
  )
  const url = URL.createObjectURL(new Blob(['\ufeff', csv], { type: 'text/csv;charset=utf-8' }))
  const a = document.createElement('a')
  a.href = url
  a.download = `membership-revenue-${report.asOf.slice(0, 10)}.csv`
  a.click()
  URL.revokeObjectURL(url)
}
