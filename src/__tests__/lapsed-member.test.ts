// A member locked out by a failed payment: a code, then Update card and nothing
// else; and who gets their membership tag back once they've paid.
import { beforeEach, describe, expect, it, vi } from 'vitest'

const h = vi.hoisted(() => ({
  billing: vi.fn(), member: null as Record<string, unknown> | null, course: null as unknown,
  contact: null as Record<string, unknown> | null, addTags: vi.fn(async () => {}), sync: vi.fn(async () => ({ success: true })),
}))
vi.mock('@/lib/billing/card', () => ({ billingStateOf: h.billing }))
vi.mock('@/lib/supabase-server', () => ({
  createAdminClient: () => ({
    from: (table: string) => {
      const q = { select: () => q, eq: () => q, limit: () => q, maybeSingle: async () => ({ data: table === 'courses' ? h.course : h.member, error: null }) }
      return q
    },
  }),
}))
vi.mock('@/lib/ghl/client', () => ({
  getContactByEmail: async () => h.contact, getContactByIdStrict: async () => h.contact, addContactTagsStrict: h.addTags,
}))
vi.mock('@/lib/sync', () => ({ syncMember: h.sync }))
vi.mock('@/lib/sync/email-change', () => ({ adoptChangedEmail: async () => 'none' }))
vi.mock('@/lib/sync/sign-in-email', () => ({ moveSignInEmail: vi.fn() }))
vi.mock('@/lib/auth/landing', () => ({ workspaceLandingPath: vi.fn() }))
vi.mock('@/lib/activity/log', () => ({ logActivity: vi.fn() }))
vi.mock('@/lib/auth/ghl-validator', () => ({ invalidateMembershipCache: vi.fn(async () => {}) }))

import { lapsedMemberPath } from '@/lib/billing/lapsed'
import { readCardLink } from '@/lib/billing/link'
import { restoreMembership } from '@/lib/billing/restore'
import { checkSignInAccess } from '@/lib/auth/sign-in'

const FORMER = {
  id: 'm1', email: 'ann@example.com', ghl_contact_id: 'ghl1', membership_status: 'cancelled',
  membership_start_date: '2026-01-01', home_course_id: 'c1', is_admin: false,
}
beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv('EMAIL_UNSUBSCRIBE_SECRET', 'secret')
  h.member = { ...FORMER }
  h.course = { community: { membership_tag: 'member-active-SD' } }
  h.contact = { id: 'ghl1', tags: ['newsletter'] }
})

describe('where a lapsed member is sent', () => {
  it('a failed payment: the card page for their own subscription', async () => {
    h.billing.mockResolvedValue({ state: 'failing', subscriptionId: 'sub_1' })
    const url = new URL(await lapsedMemberPath('m1'), 'https://app.example')
    expect(url.pathname).toBe('/update-card')
    expect(readCardLink(url.searchParams.get('t'))).toBe('sub_1')
  })
  it('one Stripe has already ended: join again', async () => {
    h.billing.mockResolvedValue({ state: 'ended', subscriptionId: 'sub_1' })
    expect(await lapsedMemberPath('m1')).toBe('/membership-required?reason=ended')
  })
  it('anyone else, or Stripe not answering: contact us', async () => {
    for (const state of ['none', 'paused', 'active']) {
      h.billing.mockResolvedValue({ state, subscriptionId: null })
      expect(await lapsedMemberPath('m1')).toBe('/membership-required?reason=contact')
    }
    h.billing.mockRejectedValue(new Error('down'))
    expect(await lapsedMemberPath('m1')).toBe('/membership-required?reason=contact')
  })
})

describe('signing in with no membership', () => {
  const rows = (upcoming: object[]) => ({
    from: (table: string) => {
      const list = { data: table === 'bookings' ? upcoming : [], error: null }
      const q: Record<string, unknown> = { maybeSingle: async () => ({ data: h.member, error: null }), then: (f: (v: unknown) => unknown) => Promise.resolve(list).then(f) }
      for (const m of ['select', 'eq', 'or', 'gte', 'not']) q[m] = () => q
      return q
    },
  }) as never
  it('is lapsed, not let in', async () => {
    expect(await checkSignInAccess(rows([]), 'ann@example.com', 'r')).toEqual({ kind: 'lapsed', memberId: 'm1' })
  })
  it('is still let in with a round ahead, and suspended stays suspended', async () => {
    expect((await checkSignInAccess(rows([{ booking_date: '2999-01-01' }]), 'ann@example.com', 'r')).kind).toBe('allowed')
    h.member = { ...FORMER, membership_status: 'suspended' }
    expect((await checkSignInAccess(rows([]), 'ann@example.com', 'r')).kind).toBe('suspended')
  })
})

describe('putting the membership back', () => {
  const fact = { id: 'sub_1', contactId: 'ghl1', email: null }
  it('adds the community’s tag and syncs the member', async () => {
    expect(await restoreMembership(fact)).toBe(true)
    expect(h.addTags).toHaveBeenCalledWith('ghl1', ['member-active-SD'])
    expect(h.sync).toHaveBeenCalledTimes(1)
  })
  it('still adds it when GHL’s workflow got there first with the old tag', async () => {
    h.contact = { id: 'ghl1', tags: ['avi member - active'] }
    expect(await restoreMembership(fact)).toBe(true)
    expect(h.addTags).toHaveBeenCalledWith('ghl1', ['member-active-SD'])
  })
  it('leaves alone a suspended member, one who still has access, and someone who never was one', async () => {
    h.member = { ...FORMER, membership_status: 'suspended' }
    expect(await restoreMembership(fact)).toBe(false)
    h.member = { ...FORMER }
    h.contact = { id: 'ghl1', tags: ['member-active-sd'] }
    expect(await restoreMembership(fact)).toBe(false)
    h.contact = { id: 'ghl1', tags: [] }
    h.member = { ...FORMER, membership_status: 'non_member', membership_start_date: null }
    expect(await restoreMembership(fact)).toBe(false)
    expect(h.addTags).not.toHaveBeenCalled()
  })
  it('fails out loud when GHL can’t be written, so Stripe delivers again', async () => {
    h.addTags.mockRejectedValueOnce(new Error('down'))
    await expect(restoreMembership(fact)).rejects.toThrow('down')
  })
})
