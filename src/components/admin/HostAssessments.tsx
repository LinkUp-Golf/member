'use client'

// Admin → Hosts → Assessments (Greg, 2026-12-20): hosts with no event on the
// calendar more than 30 days ahead, to continue or revoke with one click, and
// what's left to do about the ones revoked. Rules in
// src/lib/hosts/assessment.ts; data from /api/admin/hosts/assessments.

import { useCallback, useEffect, useState } from 'react'
import Link from 'next/link'
import { AdminButton, AdminTable, AdminTd, AdminTr, Badge } from '@/components/admin/AdminUI'
import { errorMessage } from '@/lib/errors/error-message'
import { ASSESS_DAYS_AHEAD, CONTINUE_DAYS, GRACE_DAYS } from '@/lib/hosts/assessment'
import type { AssessedHost, RevokedHost } from '@/lib/hosts/assessment-store'

interface Data { hosts: AssessedHost[]; revoked: RevokedHost[] }

/** 'Jan 19, 2027' from 'YYYY-MM-DD'. */
const day = (d: string) =>
  new Date(`${d}T12:00:00Z`).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' })

export default function HostAssessments({ onToast }: { onToast: (msg: string, ok?: boolean) => void }) {
  const [data, setData] = useState<Data | null>(null)
  const [loadFailed, setLoadFailed] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)

  const load = useCallback(async () => {
    setLoadFailed(false)
    try {
      const res = await fetch('/api/admin/hosts/assessments')
      const json = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(errorMessage(json, 'Failed to load assessments.'))
      setData(json as Data)
    } catch (err) {
      setLoadFailed(true)
      onToast(err instanceof Error ? err.message : 'Failed to load assessments.', false)
    }
  }, [onToast])

  useEffect(() => { void load() }, [load])

  const send = async (key: string, body: Record<string, string>, done: (json: { review_on?: string }) => string) => {
    setBusy(key)
    try {
      const res = await fetch('/api/admin/hosts/assessments', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const json = await res.json().catch(() => ({}))
      await load()
      if (res.ok) onToast(done(json))
      else onToast(errorMessage(json, 'That didn’t go through. Please try again.'), false)
    } catch {
      onToast('That didn’t go through. Please try again.', false)
    } finally {
      setBusy(null)
    }
  }

  if (!data) {
    return (
      <div className="py-16 text-center text-sm text-gray-400">
        {loadFailed ? <AdminButton label="Try again" variant="ghost" onClick={() => void load()} /> : 'Loading…'}
      </div>
    )
  }

  const due = data.hosts.filter(h => h.state === 'due')
  const continued = data.hosts.filter(h => h.state === 'continued')
  const headers = ['Host', 'Last event', 'Next event', 'Membership', 'Decision']

  const row = (h: AssessedHost) => (
    <AdminTr key={h.id}>
      <AdminTd>
        <span className="block font-medium text-gray-900">{h.name}</span>
        <span className="block text-xs text-gray-400">{h.venues.join(', ') || 'No venue yet'}</span>
      </AdminTd>
      <AdminTd className="whitespace-nowrap">{h.last_event ? day(h.last_event) : '—'}</AdminTd>
      <AdminTd className="whitespace-nowrap">
        {h.next_event ? day(h.next_event) : '—'}
        {h.events_ahead > 1 && <span className="block text-xs text-gray-400">{h.events_ahead} ahead</span>}
      </AdminTd>
      <AdminTd>
        <Badge label={h.own_membership ? 'Own membership' : 'Host only'} colour={h.own_membership ? 'green' : 'yellow'} />
      </AdminTd>
      <AdminTd>
        <span className="flex items-center gap-4">
          {h.state === 'due' ? (
            <AdminButton
              label="Continue"
              size="sm"
              disabled={busy !== null}
              onClick={() => void send(h.id, { action: 'continue', host_id: h.id }, j => `${h.name} stays a host${j.review_on ? `. You’ll be asked again on ${day(j.review_on)}` : ''}.`)}
            />
          ) : (
            h.review_on && <span className="text-xs text-gray-500 whitespace-nowrap">Asks again {day(h.review_on)}</span>
          )}
          <AdminButton
            label={busy === h.id ? 'Working…' : 'Revoke'}
            size="sm"
            variant="danger"
            disabled={busy !== null}
            onClick={() => void send(h.id, { action: 'revoke', host_id: h.id }, () => `${h.name} is no longer a host and is being emailed.`)}
          />
        </span>
      </AdminTd>
    </AdminTr>
  )

  return (
    <div className="space-y-8">
      <section>
        <h2 className="mb-1 text-sm font-semibold text-gray-700">To assess ({due.length})</h2>
        <p className="mb-3 text-sm text-gray-500">
          Hosts with no event more than {ASSESS_DAYS_AHEAD} days ahead. <strong>Continue</strong> keeps them a host and asks again
          in {CONTINUE_DAYS} days. <strong>Revoke</strong> ends their host status and emails them straight away. Someone marked
          “Host only” keeps member access for {GRACE_DAYS} days so they can join.
        </p>
        <AdminTable headers={headers} empty={due.length ? undefined : 'Nobody to assess.'}>{due.map(row)}</AdminTable>
      </section>

      {continued.length > 0 && (
        <section>
          <h2 className="mb-3 text-sm font-semibold text-gray-700">Continued ({continued.length})</h2>
          <AdminTable headers={headers}>{continued.map(row)}</AdminTable>
        </section>
      )}

      {data.revoked.length > 0 && (
        <section>
          <h2 className="mb-3 text-sm font-semibold text-gray-700">Revoked</h2>
          <AdminTable headers={['Member', 'Revoked', 'Member access', 'Left to do']}>
            {data.revoked.map(r => {
              const billing = r.had_membership && !r.billing_resumed
              return (
                <AdminTr key={r.id}>
                  <AdminTd>
                    <span className="block font-medium text-gray-900">{r.name}</span>
                    <span className="block text-xs text-gray-400">{r.email}</span>
                  </AdminTd>
                  <AdminTd className="whitespace-nowrap">{day(r.decided_on)}</AdminTd>
                  <AdminTd>
                    {r.had_membership ? 'Own membership'
                      : !r.access_until ? 'None'
                      : r.grace_ended ? 'Host access ended'
                      : `Through ${day(r.access_until)}`}
                  </AdminTd>
                  <AdminTd className="text-xs">
                    {billing && (
                      <span className="mb-2 flex flex-wrap items-center gap-2">
                        Resume their subscription in Stripe if it’s paused.
                        <AdminButton
                          label="Done"
                          size="sm"
                          variant="ghost"
                          disabled={busy !== null}
                          onClick={() => void send(r.id, { action: 'billing_resumed', assessment_id: r.id }, () => 'Marked as done.')}
                        />
                      </span>
                    )}
                    {r.events_ahead.length > 0 && (
                      <span className="block">
                        Still named as host on {r.events_ahead.slice(0, 5).map(e => `${day(e.date)}${e.venue ? ` (${e.venue})` : ''}`).join('; ')}
                        {r.events_ahead.length > 5 && `; and ${r.events_ahead.length - 5} more`}.{' '}
                        <Link href="/admin/calendar" className="font-medium text-green-800 underline">Change on the calendar</Link>
                      </span>
                    )}
                    {!billing && r.events_ahead.length === 0 && <span className="text-gray-400">Nothing</span>}
                  </AdminTd>
                </AdminTr>
              )
            })}
          </AdminTable>
        </section>
      )}
    </div>
  )
}
