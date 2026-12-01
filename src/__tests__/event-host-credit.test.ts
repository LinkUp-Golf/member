import { describe, it, expect } from 'vitest'
import { canSendPhoto, photoReminderDue, photoState, type PhotoFacts } from '@/lib/events/host-credit'

const LA = 'America/Los_Angeles'
const event = { event_date: '2026-12-05', tee_time: '12:00:00', actual_tee_time: null, status: 'scheduled' }
// 12:00 in December is 20:00 UTC.
const at = (utc: string) => new Date(utc)
const facts = (o: Partial<PhotoFacts> = {}): PhotoFacts => ({
  event, timezone: LA, now: at('2026-12-05T23:00:00Z'), captainsOwn: false, players: 2, proof: null, sameDayProof: false, oldRoundProof: false, ...o,
})

describe('photoState', () => {
  it('opens once the event has teed off, at the club’s actual time', () => {
    expect(photoState(facts({ now: at('2026-12-05T19:59:00Z') }))).toBe('not_yet')
    expect(photoState(facts({ now: at('2026-12-05T20:00:00Z') }))).toBe('open')
    expect(photoState(facts({ now: at('2026-12-05T20:00:00Z'), event: { ...event, actual_tee_time: '13:30:00' } }))).toBe('not_yet')
  })

  it('earns nothing for the Captain at the Captain venue, or with nobody playing', () => {
    expect(photoState(facts({ captainsOwn: true }))).toBe('captain')
    expect(photoState(facts({ players: 0 }))).toBe('no_players')
    expect(photoState(facts({ event: { ...event, status: 'cancelled' } }))).toBe('cancelled')
  })

  it('earns once a day at a venue, and once for a round copied from the old list', () => {
    expect(photoState(facts({ sameDayProof: true }))).toBe('same_day')
    expect(photoState(facts({ oldRoundProof: true }))).toBe('old_round')
    // One turned down doesn't hold the day against another event's photo.
    expect(photoState(facts({ proof: 'declined', sameDayProof: true }))).toBe('same_day')
  })

  it('keeps a photo that is waiting or paid, whatever changes after', () => {
    for (const proof of ['pending', 'approved'] as const) {
      expect(photoState(facts({ proof, players: 0 }))).toBe(proof)
      expect(photoState(facts({ proof, event: { ...event, status: 'cancelled' } }))).toBe(proof)
    }
  })

  it('may be sent, replaced or sent again, but not once paid', () => {
    expect((['open', 'pending', 'declined'] as const).every(canSendPhoto)).toBe(true)
    expect((['approved', 'captain', 'same_day', 'old_round', 'no_players', 'not_yet', 'cancelled'] as const).some(canSendPhoto)).toBe(false)
  })
})

describe('photoReminderDue', () => {
  it('is 5 hours after the tee time, and never a day late', () => {
    expect(photoReminderDue(event, LA, at('2026-12-06T00:59:00Z'))).toBe(false)
    expect(photoReminderDue(event, LA, at('2026-12-06T01:00:00Z'))).toBe(true)
    expect(photoReminderDue(event, LA, at('2026-12-06T19:59:00Z'))).toBe(true)
    expect(photoReminderDue(event, LA, at('2026-12-06T20:00:00Z'))).toBe(false)
  })

  it('follows the actual tee time', () => {
    const moved = { ...event, actual_tee_time: '13:00:00' }
    expect(photoReminderDue(moved, LA, at('2026-12-06T01:30:00Z'))).toBe(false)
    expect(photoReminderDue(moved, LA, at('2026-12-06T02:00:00Z'))).toBe(true)
  })
})
