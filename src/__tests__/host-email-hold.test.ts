import { describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({ admin: vi.fn(), notify: vi.fn() }))
vi.mock('@/lib/supabase-server', () => ({ createAdminClient: h.admin }))
vi.mock('@/lib/notify', () => ({ notifyMember: h.notify }))

import { NextRequest } from 'next/server'
import { GET } from '@/app/api/cron/host-member-reviews/route'
import { OWNER_EMAIL } from '@/lib/auth/owner'
import { hostEmailHeld } from '@/lib/hosts/email-hold'

describe('the pause on host emails', () => {
  it('stops every host but the owner', () => {
    expect(hostEmailHeld('dana@example.com', true)).toBe(true)
    expect(hostEmailHeld(null, true)).toBe(true)
    expect(hostEmailHeld(OWNER_EMAIL, true)).toBe(false)
  })
  it('stops nobody once lifted', () => expect(hostEmailHeld('dana@example.com', false)).toBe(false))
  it('ends the new-member notice before it reads, claims or sends anything', async () => {
    vi.stubEnv('CRON_SECRET', 's')
    const res = await GET(new NextRequest('https://x/api/cron/host-member-reviews', { headers: { authorization: 'Bearer s' } }))
    expect(await res.json()).toEqual({ ok: true, held: true })
    expect(h.admin).not.toHaveBeenCalled()
    expect(h.notify).not.toHaveBeenCalled()
    vi.unstubAllEnvs()
  })
})
