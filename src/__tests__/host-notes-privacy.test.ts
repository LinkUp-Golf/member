import { readFileSync } from 'fs'
// Who sees what a host wrote: a reply never reaches the concierge's own
// record or its answers, and only the owner gets through withOwnerAuth.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { NextRequest, NextResponse } from 'next/server'

const h = vi.hoisted(() => ({
  updates: [] as Record<string, unknown>[],
  email: null as Record<string, unknown> | null,
  memberEmail: 'greg@linkup.golf',
  match: vi.fn(),
  matchIntro: vi.fn(),
  receiveIntro: vi.fn(),
  receive: vi.fn(),
  ask: vi.fn(),
  send: vi.fn(),
}))

vi.mock('@/lib/supabase-server', () => ({
  createAdminClient: () => ({
    from: () => ({
      insert: () => ({ select: () => ({ single: async () => ({ data: { id: 'row' }, error: null }) }) }),
      update: (fields: Record<string, unknown>) => {
        h.updates.push(fields)
        return { eq: async () => ({ error: null }) }
      },
      select: () => ({
        eq: () => ({ maybeSingle: async () => ({ data: { email: h.memberEmail } }) }),
        ilike: () => ({ limit: async () => ({ data: [] }) }),
      }),
    }),
  }),
}))
vi.mock('@/lib/email/client', () => ({ getReceivedEmail: async () => h.email, sendEmail: h.send, maskEmail: (s: string) => s }))
vi.mock('@/lib/concierge/answer', () => ({ askConcierge: h.ask, conciergeEnabled: () => true }))
vi.mock('@/lib/concierge/calendar', () => ({ loadCalendarDigest: async () => '' }))
vi.mock('@/lib/host-notes/store', () => ({ matchHostNotesReply: h.match, receiveHostNotesReply: h.receive }))
vi.mock('@/lib/player-introductions/store', () => ({ matchIntroReply: h.matchIntro, receiveIntroReply: h.receiveIntro }))
vi.mock('@/lib/auth/with-auth', () => ({
  withAuth: (handler: (...a: unknown[]) => unknown, options: unknown) => Object.assign(
    (req: unknown) => handler(req, { userId: 'u1' }),
    { options },
  ),
}))

import { handleReceivedEmail } from '@/lib/concierge/handle'
import { withOwnerAuth } from '@/lib/auth/with-owner'

const envelope = { email_id: 'e1', from: 'Dana <dana@x.com>', subject: 'Re: today' }
const reply = (text: string, headers = {}) => ({ from: 'Dana <dana@x.com>', subject: 'Re: today', text, html: null, headers, message_id: 'm' })
const NOTES = 'Tom is selling his company.\n> Ref: LN-0123456789abcdef'

beforeEach(() => {
  h.updates.length = 0
  h.memberEmail = 'greg@linkup.golf'
  vi.clearAllMocks()
  h.match.mockResolvedValue({ requestId: 'r1' })
  h.receive.mockResolvedValue(undefined)
})

describe('a host-notes reply to info@', () => {
  it('is saved as notes, and never recorded or answered by the concierge', async () => {
    h.email = reply(NOTES)
    expect(await handleReceivedEmail(envelope)).toBe('host-notes')
    expect(h.receive).toHaveBeenCalledWith(expect.anything(), { requestId: 'r1', emailId: 'e1', from: 'dana@x.com', body: NOTES })
    expect(JSON.stringify(h.updates)).not.toContain('selling')
    expect(h.ask).not.toHaveBeenCalled()
    expect(h.send).not.toHaveBeenCalled()
  })
  it('stays private when it can’t be placed or saved', async () => {
    h.email = reply(NOTES)
    h.match.mockResolvedValueOnce({ requestId: null })
    expect(await handleReceivedEmail(envelope)).toBe('ignored')
    h.receive.mockRejectedValueOnce(new Error('down'))
    expect(await handleReceivedEmail(envelope)).toBe('failed')
    expect(JSON.stringify(h.updates)).not.toContain('selling')
    expect(h.ask).not.toHaveBeenCalled()
  })
  it('is not made of an out-of-office reply', async () => {
    h.email = reply(NOTES, { 'Auto-Submitted': 'auto-replied' })
    expect(await handleReceivedEmail(envelope)).toBe('ignored')
    expect(h.receive).not.toHaveBeenCalled()
  })
  it('leaves an ordinary email to the concierge', async () => {
    h.email = reply('What time do I play?')
    await handleReceivedEmail(envelope)
    expect(h.match).not.toHaveBeenCalled()
    expect(h.updates).toContainEqual({ question: 'What time do I play?' })
  })
})

describe('a player’s reply about introductions', () => {
  const INTRO = 'Tom should meet Frank.\n> Ref: LI-0123456789abcdef'
  it('is kept apart from host notes and from the concierge', async () => {
    h.matchIntro.mockResolvedValue('q1')
    h.email = reply(INTRO)
    expect(await handleReceivedEmail(envelope)).toBe('introductions')
    expect(h.receiveIntro).toHaveBeenCalledWith(expect.anything(), { requestId: 'q1', emailId: 'e1', body: INTRO })
    expect(h.receive).not.toHaveBeenCalled()
    expect(h.ask).not.toHaveBeenCalled()
    expect(JSON.stringify(h.updates)).not.toContain('Frank')
  })
  it('stays private when it can’t be placed', async () => {
    h.matchIntro.mockResolvedValue(null)
    h.email = reply(INTRO)
    expect(await handleReceivedEmail(envelope)).toBe('ignored')
    expect(JSON.stringify(h.updates)).not.toContain('Frank')
  })
})

describe('withOwnerAuth', () => {
  const route = withOwnerAuth(async () => NextResponse.json({ secret: true }))
  const call = () => route(new NextRequest('http://x.test/')) as Promise<Response>
  it('lets the owner through, uncached', async () => {
    const res = await call()
    expect(res.status).toBe(200)
    expect(res.headers.get('Cache-Control')).toBe('no-store')
  })
  it('answers another admin 404', async () => {
    h.memberEmail = 'admin@linkup.golf'
    const res = await call()
    expect(res.status).toBe(404)
    expect(await res.text()).not.toContain('secret')
  })
})

describe('routes that run without a session', () => {
  it.each(['src/app/api/cron/host-notes/route.ts', 'src/app/api/webhooks/resend/route.ts'])('%s never reads a cached answer', path => {
    expect(readFileSync(path, 'utf8')).toContain("export const fetchCache = 'force-no-store'")
  })
})
