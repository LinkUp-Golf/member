// When the Chrome extension syncs by itself, and what it does when nobody is
// signed in (chrome-extension/aviara-sync/background.js), against a stand-in for
// Chrome, the portal tab and the LinkUp app.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const source = readFileSync(join(process.cwd(), 'chrome-extension/aviara-sync/background.js'), 'utf8')
const PORTAL = 'https://aviaramem.ezlinksgolf.com'
const START = new Date('2026-12-06T16:00:00Z')
const HOUR = 3_600_000

type Fn = (...args: unknown[]) => unknown
let local: Record<string, unknown>
let session: Record<string, unknown>
let tabs: { id: number; url: string; status: string; discarded: boolean }[]
let signedIn: boolean
let sent: { action: string; mode?: string; reason?: string; automatic?: boolean; booked?: unknown[]; missed?: unknown[]; last_open?: string }[]
let bookedAt: unknown[]
let searches: { date: string; at: number }[]
let searchAnswer: ((date: string) => unknown) | null
let days: unknown[]
let open: unknown[]
let applied: unknown[]
let on: Record<string, Fn>
let created: Fn
let changes: unknown[]

const CHANGE = { confirmation: '100', slot: 2, from: 'Lipper, Greg/Player 2', to: 'Cisneros, Felix', kind: 'add', date: '2026-12-10', time: '12:08' }

function area(get: () => Record<string, unknown>) {
  return {
    get: async (q: string | string[] | Record<string, unknown>) => {
      const all = get()
      if (typeof q === 'string') return q in all ? { [q]: all[q] } : {}
      if (Array.isArray(q)) return Object.fromEntries(q.filter(k => k in all).map(k => [k, all[k]]))
      return { ...q, ...Object.fromEntries(Object.entries(all).filter(([k]) => k in q)) }
    },
    set: async (v: Record<string, unknown>) => { Object.assign(get(), v) },
  }
}

beforeEach(() => {
  vi.useFakeTimers({ now: START })
  local = { code: 'x'.repeat(32), app: 'https://app.linkup.golf', auto: true }
  session = {}
  tabs = [{ id: 1, url: PORTAL + '/reservations', status: 'complete', discarded: false }]
  signedIn = true
  sent = []
  applied = []
  changes = [CHANGE]
  bookedAt = []
  searches = []
  searchAnswer = null
  open = []
  days = [{ date: '2027-02-14', rule: { prefer: ['12:08', '12:00', '12:17'], from: '12:00', to: '12:35' } }]
  on = {}
  created = vi.fn()
  const event = (name: string) => ({ addListener: (f: Fn) => { on[name] = f } })
  vi.stubGlobal('chrome', {
    storage: { local: area(() => local), session: area(() => session) },
    alarms: { get: async () => ({}), create: vi.fn(), clear: async () => {}, onAlarm: event('alarm') },
    runtime: { id: 'me', onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message') },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {}, onClicked: event('iconClicked') },
    tabs: { query: async () => tabs, create: created, onUpdated: event('updated'), update: async () => {}, reload: vi.fn(async () => {}) },
    windows: { get: async () => ({ focused: false }), onRemoved: event('windowClosed') },
    idle: { queryState: async () => 'active' },
    scripting: {
      executeScript: async (o: { files?: string[]; args?: [string, unknown[]] }) => {
        if (o.files || !o.args) return [{ result: null }]
        const [name, args] = o.args
        if (name === 'orders') return [{ result: signedIn ? { ok: true, orders: [{ confirmation: '100', sponsor: 1 }] } : { ok: false, reason: 'signed_out' } }]
        if (name === 'reservation') return [{ result: { ok: true, reservation: { confirmation: '100', tee_time: '12/10/2026 12:08 PM', slots: [] } } }]
        if (name === 'bookingSetup') return [{ result: { ok: true, setup: { contactId: 1, groupId: '1', masterSponsor: '1', lastOpen: '2027-02-15' } } }]
        if (name === 'teeTimes') {
          searches.push({ date: String(args[0]), at: Date.now() })
          const other = searchAnswer?.(String(args[0]))
          if (other) return [{ result: other }]
          return [{ result: { ok: true, searchId: 's', session: 'x', times: [{ id: 'a', time: '12:17', players: 4 }, { id: 'b', time: '12:08', players: 4 }] } }]
        }
        if (name === 'book') {
          bookedAt.push(args)
          return [{ result: { ok: true, confirmation: '999' } }]
        }
        applied.push(args[0])
        return [{ result: { ok: true } }]
      },
    },
  })
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as (typeof sent)[number]
    sent.push(body)
    const answer =
      body.action === 'plan' ? { mode: body.mode, run_id: 'r', changes, problems: [] }
      : body.action === 'booking_days' ? { days, skipped: [], open }
      : body.action === 'booked' ? { lines: [] }
      : { pending: [], problems: [], message: 'Noted.' }
    return new Response(JSON.stringify(answer))
  })
  new Function(source)()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const settle = () => vi.advanceTimersByTimeAsync(80_000)
const alarm = async () => { void on.alarm?.({ name: 'sync' }); await settle() }
const page = async (info: Record<string, unknown> = { status: 'complete' }, url = PORTAL + '/reservations') => {
  void on.updated?.(1, info, { url })
  await settle()
}
const click = async (approved: unknown) => { on.message?.({ type: 'sync', approved }, { id: 'me' }, () => {}); await settle() }
const actions = () => sent.map(s => s.action)

describe('syncing by itself', () => {
  it('runs on the alarm, enters, and reports', async () => {
    await alarm()
    expect(actions()).toEqual(['plan', 'result'])
    expect(sent[0]).toMatchObject({ mode: 'enter', automatic: true })
    expect(applied).toEqual([CHANGE])
  })

  it('waits quietly when nobody is signed in, then runs on signing in', async () => {
    signedIn = false
    await alarm()
    await page()
    expect(sent).toEqual([])
    expect(local.last).toMatchObject({ waiting: true })
    signedIn = true
    await page({ url: PORTAL + '/search' }, PORTAL + '/search')
    expect(actions()).toEqual(['plan', 'result'])
  })

  it('waits the same way with no Aviara tab open, and never opens one', async () => {
    tabs = []
    await alarm()
    expect(sent).toEqual([])
    expect(created).not.toHaveBeenCalled()
  })

  it('does not run again on every page while none is due', async () => {
    await page()
    await page()
    expect(actions()).toEqual(['plan', 'result'])
    vi.setSystemTime(START.getTime() + 3 * HOUR)
    await page()
    expect(actions()).toHaveLength(4)
  })

  it('takes no notice of other sites', async () => {
    await page({ status: 'complete' }, 'https://example.com/')
    expect(sent).toEqual([])
  })

  it('only checks while automatic entry is off, and always on staging', async () => {
    local.auto = false
    await alarm()
    expect(sent).toMatchObject([{ action: 'plan', mode: 'check' }])
    local = { ...local, auto: true, app: 'https://app-dev.linkup.golf', okAt: 0 }
    session = {}
    await alarm()
    expect(sent[1]).toMatchObject({ mode: 'check' })
    expect(applied).toEqual([])
  })
})

describe('when something does go wrong', () => {
  it('reports being signed out to somebody who clicked', async () => {
    signedIn = false
    await click(null)
    expect(sent).toMatchObject([{ action: 'failed', reason: 'signed_out' }])
  })

  it('reports losing the session half way, even unasked', async () => {
    const chromeStub = (globalThis as unknown as { chrome: { scripting: { executeScript: Fn } } }).chrome
    const real = chromeStub.scripting.executeScript
    chromeStub.scripting.executeScript = async (o: unknown) =>
      (o as { args?: [string] }).args?.[0] === 'reservation' ? [{ result: { ok: false, reason: 'signed_out' } }] : real(o)
    await alarm()
    expect(sent).toMatchObject([{ action: 'failed', reason: 'signed_out' }])
  })
})

describe('approving by hand', () => {
  it('makes only the changes that were shown', async () => {
    const other = { ...CHANGE, slot: 3, from: 'Lipper, Greg/Player 3', to: 'Paige, Andrew' }
    changes = [CHANGE, other]
    await click([other])
    expect(applied).toEqual([other])
    expect(sent[0]).toMatchObject({ mode: 'enter', automatic: false })
  })
})

describe('booking a foursome ahead', () => {
  it('books nothing unless it is switched on', async () => {
    await alarm()
    expect(actions()).toEqual(['plan', 'result'])
    expect(bookedAt).toEqual([])
  })

  it('books at a sync, puts it on the calendar, then syncs', async () => {
    local.book = true
    await alarm()
    expect(actions()).toEqual(['booking_days', 'booked', 'plan', 'result'])
    expect(sent[0]).toMatchObject({ last_open: '2027-02-15' })
    // 12:08 before 12:17, whatever order the portal lists them in.
    expect(bookedAt).toHaveLength(1)
    expect((bookedAt[0] as [string, unknown, { time: string }])[2].time).toBe('12:08')
    expect(sent[1]).toMatchObject({ booked: [{ date: '2027-02-14', time: '12:08', confirmation: '999' }] })
  })

  it('looks again at every sync, not once a day', async () => {
    local.book = true
    await alarm()
    vi.setSystemTime(START.getTime() + 3 * HOUR)
    await alarm()
    expect(actions().filter(a => a === 'booking_days')).toHaveLength(2)
  })

  it('tells of a date it could not book once, not every day', async () => {
    local.book = true
    days = [{ date: '2027-02-15', rule: { prefer: ['12:00'], from: '12:00', to: '12:05' } }]
    await alarm()
    expect(sent[1]).toMatchObject({ action: 'booked', booked: [], missed: [{ date: '2027-02-15' }] })
    vi.setSystemTime(START.getTime() + 24 * HOUR)
    sent = []
    await alarm()
    expect(actions()).toEqual(['booking_days', 'plan', 'result'])
  })

  it('never books on staging', async () => {
    local = { ...local, book: true, app: 'https://app-dev.linkup.golf' }
    await alarm()
    expect(actions()).not.toContain('booking_days')
    expect(bookedAt).toEqual([])
  })
})

describe('booking a summer date', () => {
  it('names the nearest open times when 1:30 PM is not free', async () => {
    local.book = true
    days = [{ date: '2027-03-14', rule: { prefer: ['13:30'], from: '13:30', to: '13:30' } }]
    await alarm()
    expect(bookedAt).toEqual([])
    expect(sent[1]).toMatchObject({ action: 'booked', missed: [{ date: '2027-03-14', reason: '1:30 PM not free for a foursome (nearest open: 12:08 PM, 12:17 PM)' }] })
  })
})

describe('booking a group day', () => {
  it('books the tee times in a row it can, as a group, and says how many are missing', async () => {
    local.book = true
    days = [{ date: '2027-02-19', rule: { prefer: ['12:08'], from: '12:00', to: '12:35' }, group: { foursomes: 4, firstFrom: '12:00', firstTo: '12:08', held: [] } }]
    await alarm()
    const calls = bookedAt as [string, unknown, { time: string }, unknown, boolean][]
    expect(calls.map(c => [c[2].time, c[4]])).toEqual([['12:08', true], ['12:17', true]])
    expect(sent[1]).toMatchObject({
      action: 'booked',
      booked: [{ date: '2027-02-19', time: '12:08' }, { date: '2027-02-19', time: '12:17' }],
      missed: [{ date: '2027-02-19', reason: 'group day: 2 of 4 foursomes in a row (12:08 PM, 12:17 PM); no more free next to them yet' }],
    })
  })
})

describe('an earlier date that had nothing free', () => {
  const rule = { prefer: ['12:08', '12:00', '12:17'], from: '12:00', to: '12:35' }

  it('is booked when a tee time opens up, and said to have opened up', async () => {
    local.book = true
    days = []
    open = [{ date: '2027-01-05', rule }]
    await alarm()
    expect(bookedAt).toHaveLength(1)
    expect(sent[1]).toMatchObject({ action: 'booked', booked: [{ date: '2027-01-05', time: '12:08', confirmation: '999', opened_up: true }], missed: [] })
  })
  it('says nothing while it still has nothing', async () => {
    local.book = true
    days = []
    open = [{ date: '2027-01-05', rule: { prefer: ['12:00'], from: '12:00', to: '12:05' } }]
    await alarm()
    expect(actions()).toEqual(['booking_days', 'plan', 'result'])
    expect((local.last as { booking: { looked: number } }).booking.looked).toBe(1)
  })
  it('is one of five looked at in a run, and the rest get their turn', async () => {
    local.book = true
    days = []
    const none = { prefer: ['12:00'], from: '12:00', to: '12:05' }
    open = Array.from({ length: 12 }, (_, i) => ({ date: `2027-01-${10 + i}`, rule: none }))
    await alarm()
    expect(searches.map(s => s.date.slice(-2))).toEqual(['10', '11', '12', '13', '14'])
    expect((local.last as { booking: { waiting: number } }).booking.waiting).toBe(7)
    for (const h of [3, 6]) {
      vi.setSystemTime(START.getTime() + h * HOUR)
      await alarm()
    }
    expect(searches.slice(5).map(s => s.date.slice(-2))).toEqual(['15', '16', '17', '18', '19', '20', '21', '10', '11', '12'])
  })
  it('is left alone when only entering the changes clicked', async () => {
    local.book = true
    open = [{ date: '2027-01-05', rule }]
    changes = [CHANGE]
    await click([CHANGE])
    expect(bookedAt).toEqual([])
  })
})

describe('going easy on Aviara', () => {
  const rule = { prefer: ['12:08'], from: '12:00', to: '12:35' }
  const blocked = { ok: false, reason: 'blocked', detail: 'HTTP 429' }

  it('leaves eight seconds between searches, group days included', async () => {
    local.book = true
    days = [
      { date: '2027-02-14', rule },
      { date: '2027-02-19', rule, group: { foursomes: 4, firstFrom: '12:00', firstTo: '12:08', held: [] } },
    ]
    open = [{ date: '2027-01-05', rule }]
    await alarm()
    expect(searches).toHaveLength(4)
    searches.slice(1).forEach((s, i) => expect(s.at - (searches[i]?.at ?? 0)).toBeGreaterThanOrEqual(8000))
  })

  it('stops searching when refused, keeps what it booked, still syncs names, and rests six hours', async () => {
    local.book = true
    days = ['14', '15', '16'].map(d => ({ date: `2027-02-${d}`, rule }))
    searchAnswer = date => (date === '2027-02-15' ? blocked : null)
    await alarm()
    expect(searches.map(s => s.date)).toEqual(['2027-02-14', '2027-02-15'])
    expect(actions()).toEqual(['booking_days', 'booked', 'plan', 'result'])
    expect(local.last).toMatchObject({ booking: { booked: [{ date: '2027-02-14' }], error: expect.stringContaining('limiting requests') } })

    searchAnswer = null
    vi.setSystemTime(START.getTime() + 3 * HOUR)
    on.message?.({ type: 'sync', book: true }, { id: 'me' }, () => {})
    await settle()
    expect(searches).toHaveLength(2)
    expect(actions().slice(4)).toEqual(['plan', 'result'])

    vi.setSystemTime(START.getTime() + 7 * HOUR)
    await alarm()
    expect(searches.length).toBeGreaterThan(2)
  })

  it('rests too when a booking step is refused', async () => {
    local.book = true
    const c = (globalThis as unknown as { chrome: { scripting: { executeScript: Fn } } }).chrome
    const real = c.scripting.executeScript
    c.scripting.executeScript = async (o: unknown) =>
      (o as { args?: [string] }).args?.[0] === 'book' ? [{ result: { ok: false, stop: 'blocked', error: 'no' } }] : real(o)
    await alarm()
    expect(local.restUntil).toBeGreaterThan(Date.now())
  })
})
