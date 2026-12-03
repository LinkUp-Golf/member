'use client'

// Admin → Calendar: "Email all players" on a date heading (Greg, 2026-12-03).
// Shows who it goes to, starts from a draft (rain delay, course closed, tee
// time change, blank) and sends in one click — email, and a push if ticked.
// The send is POST /api/calendar/manage/day-email; rules in
// src/lib/events/day-email.ts.

import { useEffect, useMemo, useState } from 'react'
import { AdminButton } from '@/components/admin/AdminUI'
import { Modal, field, fmtDate, labelText } from '@/components/calendar/ManageEvents'
import { formatTeeTime } from '@/lib/utils'
import { DAY_EMAIL_ALWAYS_COPY, DRAFT_KINDS, MESSAGE_MAX, SUBJECT_MAX, dayEmailProblem, draftDayEmail, type DraftKind } from '@/lib/events/day-email'

interface DayInfo {
  email_on: boolean
  events: { id: string; course_id: string; venue_name: string; tee_time: string }[]
  people: { id: string; name: string; has_email: boolean; waitlisted: boolean }[]
  guest_names: string[]
}

export default function DayEmailDialog({ date, courseId, onClose, onSent, onError }: {
  date: string
  /** The page's venue filter: only that venue's events when set. */
  courseId?: string
  onClose: () => void
  onSent: (msg: string) => void
  onError: (msg: string) => void
}) {
  const [info, setInfo] = useState<DayInfo | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [kind, setKind] = useState<DraftKind>('rain_delay')
  const [subject, setSubject] = useState('')
  const [message, setMessage] = useState('')
  const [edited, setEdited] = useState(false)
  const [includeWaitlist, setIncludeWaitlist] = useState(false)
  const [push, setPush] = useState(true)
  const [copyMe, setCopyMe] = useState(true)
  const [sending, setSending] = useState(false)

  useEffect(() => {
    const q = new URLSearchParams({ date })
    if (courseId) q.set('course_id', courseId)
    fetch(`/api/calendar/manage/day-email?${q}`)
      .then(async r => {
        const json = await r.json()
        if (!r.ok) throw new Error(json.error ?? 'Could not load the day')
        setInfo(json)
      })
      .catch(e => setLoadError(e instanceof Error ? e.message : 'Could not load the day'))
  }, [date, courseId])

  const venues = useMemo(() => [...new Set((info?.events ?? []).map(e => e.venue_name))], [info])
  const teeTimes = useMemo(() => (info?.events ?? []).map(e => e.tee_time), [info])

  // A new draft replaces the text — asked first once the admin has typed.
  function pickDraft(next: DraftKind, force = false) {
    if (!force && edited && !window.confirm('Replace what you’ve written with this draft?')) return
    const d = draftDayEmail(next, date, venues, teeTimes)
    setKind(next)
    setSubject(d.subject)
    setMessage(d.message)
    setEdited(false)
  }
  useEffect(() => { if (info) pickDraft('rain_delay', true) }, [info]) // eslint-disable-line react-hooks/exhaustive-deps

  const players = (info?.people ?? []).filter(p => !p.waitlisted)
  const waiting = (info?.people ?? []).filter(p => p.waitlisted)
  const recipients = includeWaitlist ? players.length + waiting.length : players.length
  const problem = dayEmailProblem(subject, message)

  async function send() {
    if (!window.confirm(`Send this to ${recipients} player${recipients === 1 ? '' : 's'}?`)) return
    setSending(true)
    const res = await fetch('/api/calendar/manage/day-email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date,
        course_ids: courseId ? [courseId] : [],
        subject,
        message,
        include_waitlist: includeWaitlist,
        push,
        copy_me: copyMe,
      }),
    })
    const json = await res.json().catch(() => ({}))
    setSending(false)
    if (!res.ok) return onError(json.error ?? 'Could not send')
    const failed = json.failed ? `, ${json.failed} failed` : ''
    onSent(`Emailed ${json.emailed}${failed}${push ? ` · ${json.pushed} push` : ''}`)
  }

  return (
    <Modal title={`Email all players · ${fmtDate(date)}`} onClose={onClose}>
      {loadError ? (
        <p className="text-sm text-red-700">{loadError}</p>
      ) : !info ? (
        <p className="text-sm text-gray-400">Loading…</p>
      ) : (
        <div className="space-y-3">
          <p className="text-xs text-gray-500">
            {info.events.map(e => `${e.venue_name} ${formatTeeTime(e.tee_time).toUpperCase()}`).join(' · ')}
          </p>

          <div>
            <span className={labelText}>To ({recipients})</span>
            {players.length === 0 && !includeWaitlist ? (
              <p className="mt-1 text-sm text-gray-500">Nobody is signed up yet.</p>
            ) : (
              <ul className="mt-1 flex flex-wrap gap-1.5 text-xs">
                {[...players, ...(includeWaitlist ? waiting : [])].map(p => (
                  <li key={p.id} className={`rounded-full border px-2.5 py-1 ${p.waitlisted ? 'border-dashed border-gray-300 text-gray-500' : 'border-gray-200 bg-white text-gray-800'}`}>
                    {p.name}{p.waitlisted && ' (waitlist)'}
                  </li>
                ))}
              </ul>
            )}
            {waiting.length > 0 && (
              <label className="mt-2 flex items-center gap-2 text-sm text-gray-700">
                <input type="checkbox" checked={includeWaitlist} onChange={e => setIncludeWaitlist(e.target.checked)} />
                Include the waitlist ({waiting.length})
              </label>
            )}
            <p className="mt-1 text-xs text-gray-500">Always copied: {DAY_EMAIL_ALWAYS_COPY.join(', ')}.</p>
            {info.guest_names.length > 0 && (
              <p className="mt-1 text-xs text-gray-500">
                Guests have no email with us and aren’t sent it: {info.guest_names.join(', ')}.
              </p>
            )}
          </div>

          <div>
            <span className={labelText}>Start from</span>
            <div className="mt-1 flex flex-wrap gap-1.5">
              {DRAFT_KINDS.map(d => (
                <button
                  key={d.kind}
                  type="button"
                  onClick={() => pickDraft(d.kind)}
                  className={`rounded-lg px-2.5 py-1.5 text-xs font-medium ${kind === d.kind ? 'bg-green-900 text-white' : 'bg-gray-100 text-gray-600'}`}
                >
                  {d.label}
                </button>
              ))}
            </div>
          </div>

          <label className="block">
            <span className={labelText}>Subject</span>
            <input className={field} value={subject} maxLength={SUBJECT_MAX} onChange={e => { setSubject(e.target.value); setEdited(true) }} />
          </label>
          <label className="block">
            <span className={labelText}>Message</span>
            <textarea rows={10} className={field} value={message} maxLength={MESSAGE_MAX} onChange={e => { setMessage(e.target.value); setEdited(true) }} />
          </label>
          <p className="text-xs text-gray-500">Sent in the LinkUp email layout with an “Open the calendar” button. Replies go to the usual reply address.</p>

          <div className="space-y-1">
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input type="checkbox" checked={push} onChange={e => setPush(e.target.checked)} />
              Also send a push notification to the app
            </label>
            <label className="flex items-center gap-2 text-sm text-gray-700">
              <input type="checkbox" checked={copyMe} onChange={e => setCopyMe(e.target.checked)} />
              Email me a copy
            </label>
          </div>

          {!info.email_on && <p className="text-sm text-red-700">Email is switched off on this deployment, so nothing can be sent.</p>}
          {problem && (subject || message) && <p className="text-xs text-amber-700">{problem}</p>}

          <div className="flex justify-end gap-2 pt-1">
            <AdminButton label="Close" variant="ghost" onClick={onClose} />
            <AdminButton
              label={sending ? 'Sending…' : `Send to ${recipients}`}
              disabled={sending || !!problem || recipients === 0 || !info.email_on}
              onClick={() => void send()}
            />
          </div>
        </div>
      )}
    </Modal>
  )
}
