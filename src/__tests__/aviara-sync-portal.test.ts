// The Chrome extension's portal half (chrome-extension/aviara-sync/portal.js),
// against a stand-in for the Aviara portal.

import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

type Answer = { ok: boolean; reason?: string; stop?: string; error?: string; orders?: unknown[]; reservation?: { slots: { n: number; name: string }[] } }
interface Portal {
  orders(): Promise<Answer>
  reservation(c: string): Promise<Answer>
  apply(change: unknown, sponsor: number, teeTime: string): Promise<Answer>
}

const source = readFileSync(join(process.cwd(), 'chrome-extension/aviara-sync/portal.js'), 'utf8')
const TEE = '12/6/2026 12:08 PM'
const GREG = 'Lipper, Greg'
let portal: Portal
let slots: string[]
let signedIn: boolean
let calls: { path: string; body: Record<string, unknown> | null }[]
let onSave: (slot: number, name: string) => void

const json = (data: unknown, status = 200) => new Response(JSON.stringify(data), { status })

beforeEach(() => {
  slots = [GREG, `${GREG}/Player 2`, `${GREG}/Player 3`, `${GREG}/Player 4`]
  signedIn = true
  calls = []
  onSave = (slot, name) => { slots[slot - 1] = name }
  vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
    const body = init.body ? (JSON.parse(String(init.body)) as Record<string, unknown>) : null
    calls.push({ path, body })
    if (path === '/api/account/ordershistory') {
      return json({
        // Signed out with an old session, the portal still gives a name.
        ReservationName: signedIn ? GREG : 'Reservation',
        FutureOrders: signedIn ? [{ ConfirmationNumber: '100', AffiliateSponsorID: 18748, CourseID: 4790 }, { ConfirmationNumber: '7', CourseID: 1 }] : [],
      })
    }
    if (path === '/api/login/login') return json({ ContactID: signedIn ? 55 : 0 })
    if (path === '/api/account/getreservationinfo?p=100') {
      if (!signedIn) return json({ Success: false, ReservationItems: [] })
      return json({ Success: true, ReservationItems: slots.map((SlotName, i) => ({ SlotNumber: i + 1, SlotName, PlayerContactID: 55, TeeTime: TEE })) })
    }
    if (path === '/api/account/updatereservationinfo') {
      onSave(Number(body?.SlotNumber), String(body?.SlotName))
      return json({ Success: true })
    }
    return json({}, 404)
  })
  // As Chrome does: run the file, then use what it leaves on globalThis.
  new Function(source)()
  portal = (globalThis as unknown as { linkupPortal: Portal }).linkupPortal
})
afterEach(() => { vi.unstubAllGlobals() })

const add = { confirmation: '100', slot: 2, from: `${GREG}/Player 2`, to: 'Cisneros, Felix' }
const saves = () => calls.filter(c => c.path.includes('update'))

describe('reading', () => {
  it('lists this course’s reservations', async () => {
    expect((await portal.orders()).orders).toEqual([{ confirmation: '100', sponsor: 18748 }])
  })
  it('knows signed out from no reservations', async () => {
    signedIn = false
    expect(await portal.orders()).toMatchObject({ ok: false, reason: 'signed_out' })
    // Signed out half way through.
    expect(await portal.reservation('100')).toMatchObject({ ok: false, reason: 'signed_out' })
  })
  it('reports being refused, and pages it cannot read', async () => {
    vi.stubGlobal('fetch', async () => new Response('<html>', { status: 403 }))
    expect((await portal.orders()).reason).toBe('blocked')
    vi.stubGlobal('fetch', async () => new Response('<html>', { status: 200 }))
    expect((await portal.orders()).reason).toBe('blocked')
    vi.stubGlobal('fetch', async () => json({ Success: true, ReservationItems: [] }))
    expect((await portal.reservation('100')).reason).toBe('unreadable')
  })
})

describe('when the portal has a problem of its own', () => {
  afterEach(() => { vi.useRealTimers() })
  const answers = (...statuses: number[]) => {
    const real = globalThis.fetch
    let n = 0
    vi.stubGlobal('fetch', async (path: string, init: RequestInit) => {
      const status = statuses[n++] ?? 200
      if (status === 200) return real(path, init)
      calls.push({ path, body: null })
      return new Response('', { status })
    })
  }

  it('reads again, and carries on', async () => {
    vi.useFakeTimers()
    answers(500, 502)
    const answer = portal.orders()
    await vi.advanceTimersByTimeAsync(10_000)
    expect((await answer).ok).toBe(true)
  })

  it('gives up after three tries, saying what failed', async () => {
    vi.useFakeTimers()
    answers(500, 500, 500, 500, 500)
    const answer = portal.orders()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(await answer).toMatchObject({ ok: false, reason: 'error', detail: expect.stringContaining('HTTP 500 on ordershistory') })
    expect(calls).toHaveLength(3)
  })

  it('does not ask again when refused', async () => {
    answers(429, 429, 429)
    expect((await portal.orders()).reason).toBe('blocked')
    expect(calls).toHaveLength(1)
  })

  it('sends a change once, whatever comes of it', async () => {
    answers(200, 500, 200)
    expect(await portal.apply(add, 1, TEE)).toMatchObject({ ok: false, stop: 'error' })
    expect(saves()).toHaveLength(1)
  })
})

describe('changing a name', () => {
  it('sends the portal’s own request, and checks it took', async () => {
    expect(await portal.apply(add, 18748, TEE)).toEqual({ ok: true })
    expect(saves()[0]?.body).toEqual({ ConfirmID: 100, SlotName: 'Cisneros, Felix', PlayerContactID: 55, SlotNumber: 2, SponsorID: 18748 })
    expect(slots[1]).toBe('Cisneros, Felix')
  })

  it('clears to an empty slot', async () => {
    slots[1] = 'Cisneros, Felix'
    expect(await portal.apply({ ...add, from: 'Cisneros, Felix', to: `${GREG}/Player 2` }, 1, TEE)).toEqual({ ok: true })
  })

  it('sends nothing unless it is slot 2 to 4, unchanged, on the same tee time, to a name', async () => {
    const refused: [unknown, string][] = [
      [{ ...add, slot: 1, from: GREG }, TEE],
      [{ ...add, slot: 5 }, TEE],
      [{ ...add, from: 'Somebody, Else' }, TEE],
      [add, '12/6/2026 12:17 PM'],
      [{ ...add, to: '<script>' }, TEE],
      [{ ...add, to: '' }, TEE],
      [{ ...add, to: `${GREG}/Player 3` }, TEE],
    ]
    for (const [change, tee] of refused) expect((await portal.apply(change, 1, tee)).ok).toBe(false)
    expect(saves()).toEqual([])
  })

  it('says so when the portal did not keep it', async () => {
    onSave = () => {}
    expect(await portal.apply(add, 1, TEE)).toMatchObject({ ok: false, error: expect.stringContaining('Player 2') })
  })

  it('stops everything if another slot moved', async () => {
    onSave = (slot, name) => { slots[slot - 1] = name; slots[3] = name }
    expect(await portal.apply(add, 1, TEE)).toMatchObject({ ok: false, stop: 'unreadable' })
  })

  it('has no request in it that moves or cancels, and books only through the cart', () => {
    expect([...new Set([...source.matchAll(/'(\/api\/[^'?]+)/g)].map(m => m[1]))].sort()).toEqual([
      '/api/account/getreservationinfo', '/api/account/ordershistory', '/api/account/updatereservationinfo',
      '/api/cart/add', '/api/cart/checkteetimeconflicts', '/api/cart/finish', '/api/cart/getallitems',
      '/api/cart/holdreservation', '/api/cart/removeall',
      '/api/login/login', '/api/search/init', '/api/search/reservation', '/api/search/search',
    ])
    // That last one is asked who is signed in, never sent anything.
    expect(source).not.toMatch(/login\/login',/)
  })
})
