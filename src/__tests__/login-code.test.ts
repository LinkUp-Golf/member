import { createHash } from 'crypto'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { NextRequest } from 'next/server'

// ---- A small LinkUp: members, Supabase users, cookies, inbox ----

interface Member { id: string; email: string; membership_status: string; membership_start_date: null; home_course_id: string | null; is_admin: boolean }
interface Code { id: string; email: string; hash: string; attempts: number; consumed: boolean }

const world = vi.hoisted(() => ({
  members: [] as unknown[],
  devices: [] as Record<string, unknown>[],
  codes: [] as unknown[],
  users: {} as Record<string, string>, // email → user id
  cookies: {} as Record<string, string>,
  inbox: [] as { to: string[]; subject: string; text: string }[],
  contacts: {} as Record<string, unknown>,
  session: null as string | null,
  linksMade: 0,
  emailWorks: true,
  limitReached: false,
  adopt: 'new' as 'new' | 'moved' | 'failed',
  moveOk: false,
}))

vi.mock('next/headers', () => ({
  cookies: () => ({
    get: (n: string) => (n in world.cookies ? { value: world.cookies[n] } : undefined),
    set: (n: string, v: string, o: { maxAge?: number }) => {
      if (o.maxAge === 0) delete world.cookies[n]
      else world.cookies[n] = v
    },
  }),
}))
vi.mock('@/lib/rateLimit', () => ({
  authRateLimit: () => ({ allowed: true }),
  rateLimit: () => ({ allowed: true }),
}))
vi.mock('@/lib/ghl/client', () => ({ getContactByEmail: async (e: string) => world.contacts[e] ?? null }))
vi.mock('@/lib/sync', () => ({ syncMember: vi.fn() }))
vi.mock('@/lib/sync/email-change', () => ({ adoptChangedEmail: async () => world.adopt }))
vi.mock('@/lib/sync/sign-in-email', () => ({ moveSignInEmail: async () => (world.moveOk ? { moved: true } : { moved: false, reason: 'test' }) }))
vi.mock('@/lib/activity/log', () => ({ logActivity: vi.fn() }))
vi.mock('@/lib/email/client', () => ({
  sendEmail: async (m: { to: string[]; subject: string; text: string }) => {
    if (!world.emailWorks) return { sent: 0, failed: 1, skipped: false }
    world.inbox.push(m)
    return { sent: 1, failed: 0, skipped: false }
  },
}))
vi.mock('@/lib/supabase-server', () => {
  const query = (table: string) => {
    const rows = () => (table === 'members' ? world.members : table === 'trusted_devices' ? world.devices : []) as Record<string, unknown>[]
    const filters: ((r: Record<string, unknown>) => boolean)[] = []
    const q: Record<string, unknown> = {
      select: () => q,
      update: () => q,
      eq: (k: string, v: unknown) => { filters.push(r => r[k] === v); return q },
      gt: (k: string, v: string) => { filters.push(r => (r[k] as string) > v); return q },
      insert: async (r: Record<string, unknown>) => { rows().push({ id: 'd', ...r }); return { error: null } },
      maybeSingle: async () => ({ data: rows().find(r => filters.every(f => f(r))) ?? null, error: null }),
    }
    return q
  }
  return {
    createAdminClient: () => ({
      from: query,
      rpc: async (fn: string, a: { p_id: string; p_email: string; p_code_hash: string; p_max_attempts: number }) => {
        const codes = world.codes as Code[]
        if (fn === 'issue_login_code') {
          if (world.limitReached) return { data: false, error: null }
          codes.push({ id: a.p_id, email: a.p_email, hash: a.p_code_hash, attempts: 0, consumed: false })
          return { data: true, error: null }
        }
        const c = codes.find(x => x.id === a.p_id && !x.consumed && x.attempts < a.p_max_attempts)
        if (!c) return { data: null, error: null }
        c.attempts++
        c.consumed = c.hash === a.p_code_hash
        return { data: c.consumed ? c.email : null, error: null }
      },
      auth: { admin: {
        generateLink: async ({ email }: { email: string }) => {
          world.linksMade++
          const id = world.users[email]
          return id
            ? { data: { user: { id }, properties: { hashed_token: `SECRET-${id}` } }, error: null }
            : { data: null, error: { message: 'User not found' } }
        },
        createUser: async ({ email }: { email: string }) => { world.users[email] = 'new'; return { error: null } },
      } },
    }),
    createRouteHandlerClient: () => ({
      auth: { verifyOtp: async ({ token_hash }: { token_hash: string }) => {
        world.session = token_hash.replace('SECRET-', '')
        return { error: null }
      } },
    }),
  }
})

import { POST as requestCode } from '@/app/api/auth/magic-link/route'
import { POST as verifyCode } from '@/app/api/auth/verify-code/route'
import { generateCode, hashCode, parseCode } from '@/lib/auth/login-code'
import { renderLoginCodeEmail } from '@/lib/auth/login-code-email'

const DANA = 'dana@test.example'
const ADMIN = 'admin@test.example'
const member = (id: string, email: string, extra: Partial<Member> = {}): Member => ({
  id, email, membership_status: 'active', membership_start_date: null, home_course_id: 'c', is_admin: false, ...extra,
})

const call = async (handler: (r: NextRequest) => Promise<Response>, body: unknown) => {
  const res = await handler(new Request('http://localhost/x', { method: 'POST', body: JSON.stringify(body) }) as unknown as NextRequest)
  return { status: res.status, body: await res.json() as Record<string, unknown> }
}
const ask = (email: string) => call(requestCode, { email })
const enter = (code: string) => call(verifyCode, { code })
const lastCode = () => world.inbox.at(-1)!.text.match(/\d{6}/)![0]
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0')
const signInWithCode = async (email: string) => { await ask(email); return enter(lastCode()) }

beforeEach(() => {
  Object.assign(world, {
    members: [member('dana', DANA), member('boss', ADMIN, { is_admin: true })],
    devices: [], codes: [], cookies: {}, inbox: [], session: null, linksMade: 0,
    users: { [DANA]: 'dana', [ADMIN]: 'boss' },
    contacts: { [DANA]: { id: 'c1', email: DANA, tags: ['avi member - active'] }, [ADMIN]: { id: 'c2', email: ADMIN, tags: ['avi member - active'] } },
    emailWorks: true, limitReached: false, adopt: 'new', moveOk: false,
  })
})

describe('typing an email alone', () => {
  it.each([DANA, ADMIN])('signs nobody in and hands out no token (%s)', async email => {
    const res = await ask(email)
    expect(res.body).toEqual({ codeSent: true })
    expect(JSON.stringify(res.body)).not.toContain('SECRET')
    expect(world.session).toBeNull()
    expect(world.linksMade).toBe(0)
    expect(world.inbox.map(m => m.to)).toEqual([[email]])
  })

  it('answers the same for an address nobody knows, and emails nothing', async () => {
    const res = await ask('stranger@test.example')
    expect(res).toEqual({ status: 200, body: { codeSent: true } })
    expect(world.inbox).toEqual([])
    expect((await enter('000000')).status).toBe(400)
  })

  it('refuses when too many codes were sent, or the email could not be', async () => {
    world.limitReached = true
    expect((await ask(DANA)).status).toBe(429)
    world.limitReached = false
    world.emailWorks = false
    expect((await ask(DANA)).status).toBe(502)
  })
})

describe('the code', () => {
  it('signs in the address it was sent to', async () => {
    const res = await signInWithCode(DANA)
    expect(res.body).toEqual({ signedIn: true, redirectTo: '/book' })
    expect(world.session).toBe('dana')
  })

  it('works once', async () => {
    await signInWithCode(DANA)
    world.session = null
    expect((await enter(lastCode())).status).toBe(400)
    expect(world.session).toBeNull()
  })

  it('is refused after five wrong tries, even when right', async () => {
    await ask(DANA)
    const code = lastCode()
    for (let i = 0; i < 5; i++) expect((await enter(wrong(code))).status).toBe(400)
    expect((await enter(code)).status).toBe(400)
    expect(world.session).toBeNull()
  })

  it('works only in the browser that asked for it', async () => {
    await ask(DANA)
    world.cookies = {}
    expect((await enter(lastCode())).status).toBe(400)
    expect(world.session).toBeNull()
  })

  it('checks access again before signing in', async () => {
    await ask(DANA)
    delete world.contacts[DANA]
    expect((await enter(lastCode())).body).toEqual({ revoked: true })
    expect(world.session).toBeNull()
  })

  it('makes a sign-in for someone new only once the code is right', async () => {
    const NEW = 'new@test.example'
    world.contacts[NEW] = { id: 'c3', email: NEW, tags: [] }
    await ask(NEW)
    expect(world.users[NEW]).toBeUndefined()
    ;(world.members as Member[]).push(member('new', 'synced@test.example'))
    expect((await enter(lastCode())).body.signedIn).toBe(true)
    expect(world.session).toBe('new')
  })

  it('never signs in a member whose address is another account’s', async () => {
    world.users[DANA] = 'somebody-else'
    expect((await signInWithCode(DANA)).status).toBe(409)
    expect(world.session).toBeNull()
  })
})

describe('refusals kept from before', () => {
  it('a changed email that can’t be moved is a 409', async () => {
    const NEW = 'dana@new.example'
    world.contacts[NEW] = { id: 'c1', email: NEW, tags: [] }
    world.adopt = 'failed'
    expect((await ask(NEW)).status).toBe(409)
    expect(world.inbox).toEqual([])
  })

  it('suspended, and gone from GHL', async () => {
    ;(world.members[0] as Member).membership_status = 'suspended'
    expect((await ask(DANA)).body).toEqual({ suspended: true })
    ;(world.members[0] as Member).membership_status = 'active'
    delete world.contacts[DANA]
    expect((await ask(DANA)).body).toEqual({ revoked: true })
  })
})

describe('a remembered device', () => {
  it('needs no second code', async () => {
    await signInWithCode(DANA)
    world.session = null
    expect((await ask(DANA)).body).toEqual({ signedIn: true, redirectTo: '/book' })
    expect(world.session).toBe('dana')
    expect(world.inbox).toHaveLength(1)
  })

  it('stores only a hash of the key', async () => {
    await signInWithCode(DANA)
    const key = world.cookies.linkup_device ?? ''
    expect(world.devices[0]!.token_hash).toBe(createHash('sha256').update(key).digest('hex'))
    expect(JSON.stringify(world.devices)).not.toContain(key)
  })

  it('lasts 90 days', async () => {
    await signInWithCode(DANA)
    const days = (Date.parse(world.devices[0]!.expires_at as string) - Date.now()) / 86_400_000
    expect(Math.round(days)).toBe(90)
    world.devices[0]!.expires_at = new Date(Date.now() - 1000).toISOString()
    expect((await ask(DANA)).body).toEqual({ codeSent: true })
  })

  it('is never an admin’s, including a member made admin later', async () => {
    await signInWithCode(ADMIN)
    expect(world.devices).toEqual([])
    expect(world.cookies.linkup_device).toBeUndefined()

    await signInWithCode(DANA)
    ;(world.members[0] as Member).is_admin = true
    expect((await ask(DANA)).body).toEqual({ codeSent: true })
  })

  it('does not sign in anyone else, or the member at a changed email', async () => {
    await signInWithCode(DANA)
    world.session = null
    expect((await ask(ADMIN)).body).toEqual({ codeSent: true })

    const NEW = 'dana@new.example'
    ;(world.members[0] as Member).email = NEW
    world.users = { [NEW]: 'dana' }
    world.contacts[NEW] = { id: 'c1', email: NEW, tags: ['avi member - active'] }
    expect((await ask(NEW)).body).toEqual({ codeSent: true })
    expect(world.session).toBeNull()
  })

  it('still answers to the membership checks', async () => {
    await signInWithCode(DANA)
    world.session = null
    ;(world.members[0] as Member).membership_status = 'suspended'
    expect((await ask(DANA)).body).toEqual({ suspended: true })
    expect(world.session).toBeNull()
  })
})

describe('code helpers', () => {
  it('makes six digits and reads them as typed', () => {
    expect(generateCode()).toMatch(/^\d{6}$/)
    expect(parseCode('012 345')).toBe('012345')
    for (const bad of ['12345', '1234567', 'abcdef', '', null, 123456]) expect(parseCode(bad)).toBeNull()
  })

  it('hashes per request', () => {
    expect(hashCode('a', '123456')).not.toBe(hashCode('b', '123456'))
    expect(hashCode('a', '123456')).not.toContain('123456')
  })

  it('emails the code with no link in it', () => {
    const mail = renderLoginCodeEmail('012345')
    expect(mail.subject).toContain('012345')
    expect(mail.text).toContain('012345')
    expect(mail.html).not.toMatch(/href=|https?:\/\//)
  })
})
