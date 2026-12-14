import { describe, it, expect } from 'vitest'
import {
  CLUB_RULES_MAX_LENGTH,
  CLUB_RULES_TOO_LONG_MESSAGE,
  clubRulesLines,
  parseClubRules,
} from '@/lib/venues/club-rules'

describe('parseClubRules', () => {
  it('keeps the rules a host typed, one per line', () => {
    expect(parseClubRules('No hats in the clubhouse\nNo phones on the course')).toEqual({
      ok: true,
      value: 'No hats in the clubhouse\nNo phones on the course',
    })
  })

  it('clears the rules when blank', () => {
    expect(parseClubRules('')).toEqual({ ok: true, value: null })
    expect(parseClubRules('   \n  \n')).toEqual({ ok: true, value: null })
    expect(parseClubRules(null)).toEqual({ ok: true, value: null })
    expect(parseClubRules(undefined)).toEqual({ ok: true, value: null })
  })

  it('tidies line endings, trailing spaces and runs of blank lines', () => {
    expect(parseClubRules('  A  \r\nB\r\n\r\n\r\n\r\nC  ')).toEqual({ ok: true, value: 'A\nB\n\nC' })
  })

  it('refuses anything that is not text', () => {
    expect(parseClubRules(42)).toEqual({ ok: false, error: 'Club rules must be text.' })
    expect(parseClubRules(['No hats'])).toEqual({ ok: false, error: 'Club rules must be text.' })
  })

  it('refuses rules over the limit rather than cutting them', () => {
    expect(parseClubRules('x'.repeat(CLUB_RULES_MAX_LENGTH))).toEqual({ ok: true, value: 'x'.repeat(CLUB_RULES_MAX_LENGTH) })
    expect(parseClubRules('x'.repeat(CLUB_RULES_MAX_LENGTH + 1))).toEqual({ ok: false, error: CLUB_RULES_TOO_LONG_MESSAGE })
  })
})

describe('clubRulesLines', () => {
  it('gives one line per rule, without the bullets the host typed', () => {
    expect(clubRulesLines('- No hats in the clubhouse\n* No phones\n• Collared shirts\n1. Spikeless shoes\n2) Soft spikes only')).toEqual([
      'No hats in the clubhouse',
      'No phones',
      'Collared shirts',
      'Spikeless shoes',
      'Soft spikes only',
    ])
  })

  it('drops blank lines and keeps a dash inside a rule', () => {
    expect(clubRulesLines('Change shoes in the locker room - not the parking lot\n\n\nNo denim')).toEqual([
      'Change shoes in the locker room - not the parking lot',
      'No denim',
    ])
  })

  it('has nothing to show for no rules', () => {
    expect(clubRulesLines(null)).toEqual([])
    expect(clubRulesLines('')).toEqual([])
  })
})
