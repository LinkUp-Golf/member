'use client'

// Admin → Calendar: "Shuffle sheet players" on a date heading (Greg,
// 2026-12-15). Lists the day's players venue by venue, in tee-time order, and
// copies them for the Foursome Shuffle sheet's Players block (Name, Title,
// Company, LinkedIn, Email, Phone): click the first Name cell in Google Sheets
// and paste. Or downloads them as a CSV. Reads
// GET /api/calendar/manage/shuffle-players; rules in
// src/lib/events/shuffle-players.ts.

import { useEffect, useMemo, useState } from 'react'
import { AdminButton } from '@/components/admin/AdminUI'
import { Modal, fmtDate } from '@/components/calendar/ManageEvents'
import { formatTeeTime } from '@/lib/utils'
import { shuffleCsv, shuffleTsv, type ShufflePlayer } from '@/lib/events/shuffle-players'

interface DayPlayers {
  venues: { id: string; name: string }[]
  players: ShufflePlayer[]
}

export default function ShufflePlayersDialog({ date, courseId, onClose, onCopied, onError }: {
  date: string
  /** The page's venue filter: only that venue when set. */
  courseId?: string
  onClose: () => void
  onCopied: (msg: string) => void
  onError: (msg: string) => void
}) {
  const [data, setData] = useState<DayPlayers | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)

  useEffect(() => {
    const q = new URLSearchParams({ date })
    if (courseId) q.set('course_id', courseId)
    fetch(`/api/calendar/manage/shuffle-players?${q}`)
      .then(async r => {
        const json = await r.json()
        if (!r.ok) throw new Error(json.error ?? 'Could not load the players')
        setData(json)
      })
      .catch(e => setLoadError(e instanceof Error ? e.message : 'Could not load the players'))
  }, [date, courseId])

  const byVenue = useMemo(
    () => (data?.venues ?? [])
      .map(v => ({ ...v, players: (data?.players ?? []).filter(p => p.courseId === v.id) }))
      .filter(v => v.players.length > 0),
    [data],
  )

  async function copy(name: string, players: ShufflePlayer[]) {
    try {
      await navigator.clipboard.writeText(shuffleTsv(players))
      onCopied(`Copied ${players.length} players from ${name}. In the sheet, click the first Name cell and paste.`)
    } catch {
      onError('Your browser wouldn’t copy. Use Download CSV instead.')
    }
  }

  function download(name: string, players: ShufflePlayer[]) {
    const blob = new Blob([shuffleCsv(players)], { type: 'text/csv;charset=utf-8' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `Shuffle players - ${name.replace(/[\\/:*?"<>|]+/g, ' ').trim()} - ${date}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  return (
    <Modal title={`Shuffle sheet players · ${fmtDate(date)}`} onClose={onClose}>
      {loadError && <p className="text-sm text-red-600">{loadError}</p>}
      {!data && !loadError && <p className="text-sm text-gray-500">Loading…</p>}
      {data && byVenue.length === 0 && <p className="text-sm text-gray-500">Nobody is signed up that day.</p>}
      <div className="space-y-6">
        {byVenue.map(v => {
          const missing = v.players.filter(p => !p.guest && (!p.title || !p.company || !p.linkedin || !p.phone)).length
          return (
            <section key={v.id}>
              <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                <h3 className="font-semibold text-gray-900">{v.name} <span className="font-normal text-gray-500">· {v.players.length} players</span></h3>
                <div className="flex gap-2">
                  <AdminButton label="Copy for the sheet" size="sm" onClick={() => void copy(v.name, v.players)} />
                  <AdminButton label="Download CSV" size="sm" variant="ghost" onClick={() => download(v.name, v.players)} />
                </div>
              </div>
              <ol className="divide-y divide-gray-100 rounded-xl border border-gray-200 text-sm">
                {v.players.map((p, i) => {
                  const newTee = i === 0 || v.players[i - 1]?.teeTime !== p.teeTime
                  return (
                    <li key={`${p.name}-${i}`} className={`px-3 py-2 ${newTee && i > 0 ? 'border-t-2 border-t-gray-200' : ''}`}>
                      <div className="flex items-baseline justify-between gap-2">
                        <span className="font-medium text-gray-900">
                          {p.name}
                          {p.host && <span className="ml-2 rounded bg-green-50 px-1.5 py-0.5 text-xs text-green-800">Host</span>}
                          {p.lateRequest && <span className="ml-2 rounded bg-amber-50 px-1.5 py-0.5 text-xs text-amber-800">Late request</span>}
                          {p.guest && <span className="ml-2 rounded bg-gray-100 px-1.5 py-0.5 text-xs text-gray-600">Guest</span>}
                        </span>
                        {newTee && p.teeTime && <span className="shrink-0 text-xs text-gray-500">{formatTeeTime(`${p.teeTime}:00`).toUpperCase()}</span>}
                      </div>
                      {(p.title || p.company) && <p className="text-gray-500">{[p.title, p.company].filter(Boolean).join(', ')}</p>}
                    </li>
                  )
                })}
              </ol>
              {missing > 0 && (
                <p className="mt-2 text-xs text-gray-500">
                  {missing} {missing === 1 ? 'player is' : 'players are'} missing a title, company, LinkedIn or phone. Those cells will be blank; add them in GHL.
                </p>
              )}
            </section>
          )
        })}
      </div>
      <p className="mt-4 text-xs text-gray-500">
        Copy puts the players in Name, Title, Company, LinkedIn, Email, Phone order with no header row, ready to paste
        under the Players heading of the Foursome Shuffle sheet.
      </p>
    </Modal>
  )
}
