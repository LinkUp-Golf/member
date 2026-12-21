import { describe, it, expect, vi } from 'vitest'

vi.mock('@/lib/supabase-server', () => ({ createAdminClient: vi.fn() }))

import { assessmentState, graceIsOver, graceTagsHeld, reviewOn, revokePlan } from '@/lib/hosts/assessment'
import { ALL_LOGIN_TAGS, communityMemberSlugs, hasAnyAccessTag, hasHostTag, hasMembershipTag, isGuestOnly } from '@/lib/ghl/tags'
import { listedInDirectory } from '@/lib/members/directory'
import { NotificationTemplates } from '@/lib/push'

const TODAY = '2026-12-20'

describe('who is assessed', () => {
  it('is any host with nothing more than 30 days ahead', () => {
    expect(assessmentState([], null, TODAY)).toBe('due')
    expect(assessmentState(['2026-12-22', '2027-01-19'], null, TODAY)).toBe('due') // exactly 30 days isn't more
    expect(assessmentState(['2027-01-20'], null, TODAY)).toBe('fine')
  })

  it('leaves a continued host alone until the review day', () => {
    const kept = { decision: 'continue' as const, review_on: reviewOn(TODAY) }
    expect(kept.review_on).toBe('2027-01-19')
    expect(assessmentState([], kept, '2027-01-18')).toBe('continued')
    expect(assessmentState([], kept, '2027-01-19')).toBe('due')
  })

  it('starts afresh for someone made a host again after a revoke', () => {
    expect(assessmentState([], { decision: 'revoke', review_on: null }, TODAY)).toBe('due')
  })
})

describe('revoking', () => {
  it('only takes the host tag off someone with a membership of their own', () => {
    expect(revokePlan(['Host-San Diego', 'member-active-sd', 'owners'], TODAY)).toEqual({
      remove: ['Host-San Diego'], add: [], hadMembership: true, graceEndsOn: null, tags: ['member-active-sd', 'owners'],
    })
  })

  it('gives someone whose membership was hosting 14 days, per community', () => {
    const plan = revokePlan(['host', 'host-san diego', 'nbd client'], TODAY)
    expect(plan).toEqual({
      remove: ['host', 'host-san diego'], add: ['host-grace-san diego'], hadMembership: false,
      graceEndsOn: '2027-01-03', tags: ['nbd client', 'host-grace-san diego'],
    })
    expect(revokePlan(['host-oc'], TODAY).add).toEqual(['host-grace-oc'])
  })

  it('gives no days to the old host tag alone, which was never a membership', () => {
    expect(revokePlan(['host'], TODAY)).toMatchObject({ add: [], graceEndsOn: null, tags: [] })
  })
})

describe('the grace tag', () => {
  const tags = ['host-grace-san diego']
  it('is member access without hosting, and not a paid membership', () => {
    expect(isGuestOnly(tags)).toBe(false)
    expect(hasAnyAccessTag(tags)).toBe(true)
    expect(communityMemberSlugs(tags)).toEqual(['san-diego'])
    expect(listedInDirectory({ first_name: 'Ann', ghl_tags: tags }, 'member-active-SD', 'san-diego')).toBe(true)
    expect(hasHostTag(tags)).toBe(false)
    expect(hasMembershipTag(tags)).toBe(false)
    expect(ALL_LOGIN_TAGS).toContain('host-grace-san diego')
  })

  it('ends on its day, or sooner if they joined or host again', () => {
    expect(graceIsOver('2027-01-03', tags, '2027-01-02')).toBe(false)
    expect(graceIsOver('2027-01-03', tags, '2027-01-03')).toBe(true)
    expect(graceIsOver('2027-01-03', [...tags, 'member-active-SD'], TODAY)).toBe(true)
    expect(graceIsOver('2027-01-03', [...tags, 'host-san diego'], TODAY)).toBe(true)
    expect(graceTagsHeld(['Host-Grace-OC', 'owners'])).toEqual(['Host-Grace-OC'])
  })
})

describe('the emails', () => {
  it('tells a host-only member when access ends and how to join', () => {
    const p = NotificationTemplates.hostStatusRevoked('jane', false, '2027-01-02')
    expect(p.body).toContain('Jane, thank you')
    expect(p.body).toContain('Saturday, January 2')
    expect(p.body).not.toContain('billing')
    expect(p.cta).toBe('Become a member')
  })

  it('tells a member their own membership carries on', () => {
    const p = NotificationTemplates.hostStatusRevoked('', true, null)
    expect(p.body).toContain('Your membership carries on')
    expect(p.url).toBe('/calendar')
  })

  it('names the hosts to assess, ten at most', () => {
    expect(NotificationTemplates.hostsToAssessForAdmins(['John Simon']).title).toBe('Host to assess: John Simon')
    const many = NotificationTemplates.hostsToAssessForAdmins(Array.from({ length: 12 }, (_, i) => `H${i}`))
    expect(many.title).toBe('12 hosts to assess')
    expect(many.body).toContain('and 2 more')
  })
})
