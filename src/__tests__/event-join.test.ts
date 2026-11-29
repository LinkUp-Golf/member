import { describe, it, expect } from 'vitest'
import { EVENT_ACTION_MESSAGES, errorFromSql } from '@/lib/events/join'

describe('errorFromSql', () => {
  it('maps each code the SQL functions raise', () => {
    expect(errorFromSql('EVENT_NOT_FOUND')).toBe('event_not_found')
    expect(errorFromSql('NOT_SCHEDULED')).toBe('not_scheduled')
    expect(errorFromSql('ALREADY_JOINED')).toBe('already_joined')
    expect(errorFromSql('NOT_WAITLISTED')).toBe('not_waitlisted')
    expect(errorFromSql('SLOT_TAKEN')).toBe('slot_taken')
    expect(errorFromSql('NOT_JOINED')).toBe('not_joined')
  })

  it('reads anything else as a plain failure', () => {
    expect(errorFromSql('duplicate key value violates unique constraint')).toBe('failed')
    expect(errorFromSql(undefined)).toBe('failed')
  })

  it('has a message for every outcome', () => {
    for (const message of Object.values(EVENT_ACTION_MESSAGES)) expect(message.length).toBeGreaterThan(0)
  })
})
