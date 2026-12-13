import { describe, it, expect } from 'vitest'
import { communityFromTags } from '@/lib/ghl/profile-fields'
import {
  ALL_LOGIN_TAGS,
  COURSE_SLUGS,
  MEMBERSHIP_TAGS,
  courseSlugForTag,
  courseTagsHeld,
  hasAnyAccessTag,
  hasCourseAccessTag,
  hasHostTag,
  hasMembershipTag,
  hasPartnerTag,
  isGuestOnly,
  MEMBER_GUEST_TAG,
  tagsOverlap,
  roleTagsChanged,
  hostCommunitySlugs,
  communityMemberSlugs,
  hasHostMembership,
} from '@/lib/ghl/tags'

// The tag map is the gate on login, home course, course_memberships and
// referral commission all at once, so a typo here is an outage rather than a
// bug. These lock down what each tag is worth.

const SD = 'member-active-SD'

describe('member-active-SD', () => {
  it('grants app access on its own', () => {
    expect(hasAnyAccessTag([SD])).toBe(true)
  })

  it('counts as course access, so the holder is a golf member not a role-only user', () => {
    expect(hasCourseAccessTag([SD])).toBe(true)
  })

  it('counts as a membership, so a referral converting into it earns commission', () => {
    expect(hasMembershipTag([SD])).toBe(true)
  })

  it('maps to Aviara', () => {
    expect(courseSlugForTag(SD)).toBe('aviara')
  })

  it('is swept by the bulk GHL sync', () => {
    // runBulkGhlSync iterates this list to query GHL for contacts. Missing here
    // means a member holding only this tag is never imported.
    expect(ALL_LOGIN_TAGS).toContain(SD)
  })
})

describe('the tags it sits beside', () => {
  it('leaves the existing Aviara tags working', () => {
    // Adding SD is additive — no member carrying an older spelling loses access.
    for (const tag of ['avi member', 'avi member - active', 'nbd client']) {
      expect(hasCourseAccessTag([tag]), tag).toBe(true)
      expect(courseSlugForTag(tag), tag).toBe('aviara')
    }
  })

  it('keeps nbd client as access without membership', () => {
    // Access and membership are deliberately different sets: an NBD client can
    // book, but no referral partner gets paid for one.
    expect(hasCourseAccessTag(['nbd client'])).toBe(true)
    expect(hasMembershipTag(['nbd client'])).toBe(false)
  })

  it('does not treat a role tag as course access', () => {
    // A host or partner with no golf membership syncs as 'non_member' with no
    // home course — hasCourseAccessTag is what decides that.
    expect(hasAnyAccessTag(['host'])).toBe(true)
    expect(hasCourseAccessTag(['host'])).toBe(false)
    expect(hasHostTag(['host'])).toBe(true)
    expect(hasPartnerTag(['referral-partner'])).toBe(true)
  })

  it('grants nothing for an unrelated tag', () => {
    expect(hasAnyAccessTag(['newsletter', 'some-other-tag'])).toBe(false)
    expect(courseSlugForTag('newsletter')).toBeNull()
  })
})

describe('matching is case-insensitive', () => {
  // GHL applies its own case rules to a tag name and an admin can retype one by
  // hand when granting access. Exact matching would put course access — and the
  // login gate behind it — at the mercy of capitalisation nobody controls.
  const VARIANTS = ['member-active-sd', 'MEMBER-ACTIVE-SD', 'Member-Active-SD', '  member-active-SD  ']

  it('recognises every casing of a course tag', () => {
    for (const tag of VARIANTS) {
      expect(hasAnyAccessTag([tag]), tag).toBe(true)
      expect(hasCourseAccessTag([tag]), tag).toBe(true)
      expect(hasMembershipTag([tag]), tag).toBe(true)
      expect(courseSlugForTag(tag), tag).toBe('aviara')
    }
  })

  it('recognises every casing of a role tag', () => {
    expect(hasHostTag(['HOST'])).toBe(true)
    expect(hasPartnerTag(['Referral-Partner'])).toBe(true)
  })

  it('returns the canonical spelling whatever came in', () => {
    // Callers index COURSE_TAG_MAP with this, so it has to be a real key.
    expect(courseTagsHeld(['MEMBER-ACTIVE-SD'])).toEqual(['member-active-SD'])
    expect(courseTagsHeld(['AVI MEMBER'])).toEqual(['avi member'])
  })

  it('orders held tags by the map, so the home course is stable', () => {
    // syncMember takes the first entry as the home course. Deriving it from the
    // order GHL happened to return the contact's tags in would make a member's
    // home course wobble between syncs.
    expect(courseTagsHeld(['nbd client', 'MEMBER-ACTIVE-SD', 'avi member'])).toEqual([
      'avi member', 'member-active-SD', 'nbd client',
    ])
  })

  it('overlaps two lists regardless of case', () => {
    expect(tagsOverlap(['MEMBER-ACTIVE-SD'], ['member-active-SD'])).toBe(true)
    expect(tagsOverlap(['nbd client'], ['avi member'])).toBe(false)
    expect(tagsOverlap([], ['avi member'])).toBe(false)
  })

  it('still rejects a tag that only looks similar', () => {
    // Case-insensitive, not fuzzy.
    expect(hasAnyAccessTag(['member-active-LA'])).toBe(false)
    expect(hasAnyAccessTag(['memberactive-sd'])).toBe(false)
  })
})

describe('derived lists stay consistent', () => {
  it('every membership tag is also an access tag', () => {
    // The reverse isn't true (nbd client). But a membership tag that didn't
    // grant access would pay commission to someone who can't book.
    for (const tag of MEMBERSHIP_TAGS) expect(hasCourseAccessTag([tag]), tag).toBe(true)
  })

  it('exposes one course slug, deduplicated across the four tags', () => {
    expect(COURSE_SLUGS).toEqual(['aviara'])
  })
})

describe('isGuestOnly — who the guest gate refuses', () => {
  it('is a guest with only the guest tag, and may still sign in', () => {
    expect(isGuestOnly([MEMBER_GUEST_TAG])).toBe(true)
    expect(hasAnyAccessTag([MEMBER_GUEST_TAG])).toBe(true)
  })

  it('never counts the guest tag as a membership', () => {
    expect(hasMembershipTag([MEMBER_GUEST_TAG])).toBe(false)
  })

  it('is not a guest once they hold any membership tag', () => {
    for (const tag of MEMBERSHIP_TAGS) expect(isGuestOnly([MEMBER_GUEST_TAG, tag]), tag).toBe(false)
  })

  it('is not a guest when they hold a host or partner role', () => {
    expect(isGuestOnly(['nbd client', 'host'])).toBe(false)
    expect(isGuestOnly(['referral-partner'])).toBe(false)
  })

  it('treats access without a membership as a guest', () => {
    expect(isGuestOnly(['nbd client'])).toBe(true)
  })
})

describe('roleTagsChanged', () => {
  it('notices a host or partner tag given or taken away in GHL', () => {
    expect(roleTagsChanged(['member-active-SD'], ['member-active-SD', 'host'])).toBe(true)
    expect(roleTagsChanged(['member-active-SD', 'host'], ['member-active-SD'])).toBe(true)
    expect(roleTagsChanged([], ['referral-partner'])).toBe(true)
  })

  it('ignores spelling and tags that are not roles', () => {
    expect(roleTagsChanged(['host'], [' Host ', 'member-active-SD'])).toBe(false)
    expect(roleTagsChanged([], ['santaluz host', 'hosts'])).toBe(false)
  })
})

describe('host-<community> tags', () => {
  it('makes a host and names their community', () => {
    expect(hasHostTag(['Host-San Diego'])).toBe(true)
    expect(hostCommunitySlugs(['member-active-SD', 'host-san diego'])).toEqual(['san-diego'])
  })

  it('still reads the old host tag, with no community', () => {
    expect(hasHostTag(['host'])).toBe(true)
    expect(hostCommunitySlugs(['host'])).toEqual([])
  })

  it('ignores host-something that is not a community', () => {
    expect(hasHostTag(['host-application'])).toBe(false)
    expect(hostCommunitySlugs(['host-application'])).toEqual([])
  })

  it('notices the community changing', () => {
    expect(roleTagsChanged(['host'], ['host-san diego'])).toBe(true)
    expect(roleTagsChanged(['host-san diego'], ['HOST-SAN DIEGO'])).toBe(false)
  })
})

describe('Orange County and Riverside tags', () => {
  it('makes members of them, not guests', () => {
    for (const tag of ['member-active-oc', 'MEMBER-ACTIVE-Riverside']) {
      expect(hasCourseAccessTag([tag])).toBe(true)
      expect(isGuestOnly([tag])).toBe(false)
    }
    expect(communityMemberSlugs(['member-active-oc'])).toEqual(['orange-county'])
    expect(communityMemberSlugs(['member-active-riverside'])).toEqual(['riverside'])
  })

  it('makes hosts of them, in their community', () => {
    expect(hostCommunitySlugs(['host-oc'])).toEqual(['orange-county'])
    expect(hostCommunitySlugs(['host-riverside', 'host-san diego'])).toEqual(['riverside', 'san-diego'])
  })

  it('names the community on the profile', () => {
    expect(communityFromTags(['member-active-oc'])).toBe('Orange County')
    expect(communityFromTags(['member-active-riverside'])).toBe('Riverside')
  })
})

describe('a host is a member of their community (Greg, 2026-12-12)', () => {
  it('makes a host-<community> tag a membership of that community', () => {
    expect(hasCourseAccessTag(['host-san diego'])).toBe(true)
    expect(communityMemberSlugs(['host-san diego'])).toEqual(['san-diego'])
    expect(communityMemberSlugs(['HOST-OC'])).toEqual(['orange-county'])
    expect(hasHostMembership(['host-riverside'])).toBe(true)
  })

  it('puts a community membership tag ahead of a host tag, each community once', () => {
    expect(communityMemberSlugs(['host-san diego', 'member-active-oc'])).toEqual(['orange-county', 'san-diego'])
    expect(communityMemberSlugs(['host-oc', 'member-active-oc'])).toEqual(['orange-county'])
  })

  it('is still not a membership tag: no GHL workflow, no commission', () => {
    expect(hasMembershipTag(['host-san diego'])).toBe(false)
  })

  it('gives the old community-less host tag no membership', () => {
    expect(hasCourseAccessTag(['host'])).toBe(false)
    expect(hasHostMembership(['host'])).toBe(false)
  })
})
