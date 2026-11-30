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
let sent: { action: string; mode?: string; reason?: string; automatic?: boolean }[]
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
  on = {}
  created = vi.fn()
  const event = (name: string) => ({ addListener: (f: Fn) => { on[name] = f } })
  vi.stubGlobal('chrome', {
    storage: { local: area(() => local), session: area(() => session) },
    alarms: { get: async () => ({}), create: vi.fn(), clear: async () => {}, onAlarm: event('alarm') },
    runtime: { id: 'me', onInstalled: event('installed'), onStartup: event('startup'), onMessage: event('message') },
    action: { setBadgeText: () => {}, setBadgeBackgroundColor: () => {} },
    tabs: { query: async () => tabs, create: created, onUpdated: event('updated'), update: async () => {}, reload: vi.fn(async () => {}) },
    windows: { get: async () => ({ focused: false }) },
    idle: { queryState: async () => 'active' },
    scripting: {
      executeScript: async (o: { files?: string[]; args?: [string, unknown[]] }) => {
        if (o.files || !o.args) return [{ result: null }]
        const [name, args] = o.args
        if (name === 'orders') return [{ result: signedIn ? { ok: true, orders: [{ confirmation: '100', sponsor: 1 }] } : { ok: false, reason: 'signed_out' } }]
        if (name === 'reservation') return [{ result: { ok: true, reservation: { confirmation: '100', tee_time: '12/10/2026 12:08 PM', slots: [] } } }]
        applied.push(args[0])
        return [{ result: { ok: true } }]
      },
    },
  })
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as (typeof sent)[number]
    sent.push(body)
    const answer = body.action === 'plan' ? { mode: body.mode, run_id: 'r', changes, problems: [] } : { pending: [], problems: [], message: 'Noted.' }
    return new Response(JSON.stringify(answer))
  })
  new Function(source)()
})
afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

const settle = () => vi.advanceTimersByTimeAsync(30_000)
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
