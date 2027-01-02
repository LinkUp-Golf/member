import { describe, it, expect } from 'vitest'
import { websitePlayTarget } from '@/lib/nav/website-play'

describe('a click on the website’s booking calendar picture', () => {
  it('takes a signed-in member to the calendar', () => {
    expect(websitePlayTarget({ signedIn: true, knownDevice: false })).toBe('/calendar')
    expect(websitePlayTarget({ signedIn: true, knownDevice: true })).toBe('/calendar')
  })
  it('takes a signed-out member on a device they have used to sign in', () => {
    expect(websitePlayTarget({ signedIn: false, knownDevice: true })).toBe('/login')
  })
  it('takes everyone else to the website’s sign-up page', () => {
    expect(websitePlayTarget({ signedIn: false, knownDevice: false })).toBe('https://linkup.golf/join')
  })
})
