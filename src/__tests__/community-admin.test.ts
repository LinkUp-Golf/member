import { describe, it, expect } from 'vitest'
import { communityInput, communitySlug } from '@/lib/communities/admin'

describe('communityInput', () => {
  it('needs a name to create one, and makes its slug', () => {
    expect(communityInput({ name: 'Orange County', membership_tag: ' member-active-OC ' }, true)).toEqual({
      ok: true,
      value: { name: 'Orange County', slug: 'orange-county', membership_tag: 'member-active-OC' },
    })
    expect(communityInput({}, true).ok).toBe(false)
  })

  it('edits only what was sent, and clears an empty tag', () => {
    expect(communityInput({ membership_tag: '' }, false)).toEqual({ ok: true, value: { membership_tag: null } })
    expect(communityInput({}, false).ok).toBe(false)
  })

  it('refuses a timezone that isn’t one', () => {
    expect(communityInput({ timezone: 'Pacific' }, false).ok).toBe(false)
    expect(communityInput({ timezone: 'America/Los_Angeles' }, false).ok).toBe(true)
  })

  it('slugs names', () => {
    expect(communitySlug('  Riverside & Inland Empire ')).toBe('riverside-inland-empire')
  })
})
