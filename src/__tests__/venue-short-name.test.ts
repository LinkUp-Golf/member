import { describe, expect, it } from 'vitest'
import { autoShortName, parseShortName, shortVenueName, SHORT_NAME_MAX_LENGTH } from '@/lib/venues/short-name'

describe('autoShortName', () => {
  it.each([
    ['The Park Hyatt Aviara', 'Aviara'],
    ['Park Hyatt Aviara Golf Club', 'Aviara'],
    ['Aviara', 'Aviara'],
    ['The Crosby Club', 'Crosby'],
    ['Maderas Golf Club', 'Maderas'],
    ['Rancho Santa Fe Country Club', 'Rancho Santa Fe'],
    ['Country Club of Rancho Bernardo', 'Rancho Bernardo'],
    ['The Country Club of Rancho Bernardo', 'Rancho Bernardo'],
    ['Rancho Bernardo Inn', 'Rancho Bernardo Inn'],
    ['Torrey Pines Golf Course - South', 'Torrey Pines - South'],
    ['Torrey Pines North', 'Torrey Pines North'],
    ['Big Canyon Golf & Country Club', 'Big Canyon'],
    ['Omni La Costa Resort & Spa', 'La Costa'],
    ['The Golf Club at The Bridges', 'Bridges'],
    ['The Bridges at Rancho Santa Fe', 'Bridges at Rancho Santa Fe'],
    ['Fairbanks Ranch', 'Fairbanks Ranch'],
    ['The Heights', 'Heights'],
    ['  Del Mar   Country Club ', 'Del Mar'],
  ])('%s → %s', (name, short) => expect(autoShortName(name)).toBe(short))

  it('keeps a name that is nothing but those words, and only whole words go', () => {
    expect(autoShortName('The Golf Club')).toBe('The Golf Club')
    expect(autoShortName('Country Club')).toBe('Country Club')
    expect(autoShortName('Theodore Resorts Clubhouse')).toBe('Theodore Resorts Clubhouse')
    expect(autoShortName('')).toBe('')
  })
})

describe('shortVenueName', () => {
  it("uses the admin's when there is one", () => {
    expect(shortVenueName('Rancho Santa Fe Golf Club', 'RSF')).toBe('RSF')
    expect(shortVenueName('Rancho Santa Fe Golf Club', '  ')).toBe('Rancho Santa Fe')
    expect(shortVenueName('Rancho Santa Fe Golf Club', null)).toBe('Rancho Santa Fe')
  })
})

describe('parseShortName', () => {
  it('tidies, clears on blank, and refuses what is too long or not text', () => {
    expect(parseShortName('  Torrey   South ')).toEqual({ ok: true, value: 'Torrey South' })
    expect(parseShortName('  ')).toEqual({ ok: true, value: null })
    expect(parseShortName(undefined)).toEqual({ ok: true, value: null })
    expect(parseShortName('x'.repeat(SHORT_NAME_MAX_LENGTH)).ok).toBe(true)
    expect(parseShortName('x'.repeat(SHORT_NAME_MAX_LENGTH + 1)).ok).toBe(false)
    expect(parseShortName(5).ok).toBe(false)
  })
})
