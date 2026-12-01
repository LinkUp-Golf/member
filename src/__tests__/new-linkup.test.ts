import { describe, it, expect } from 'vitest'
import { clubRequest, emptyNewClub, newClubStarted, validateNewClub } from '@/lib/hosts/new-linkup'
import { validateProposedClub } from '@/lib/validation'
import { hostEventCounts } from '@/lib/events/host-counts'

describe('a club a host asks for', () => {
  it('needs only a name', () => {
    expect(validateNewClub({ name: 'Torrey Pines', website: '' })).toEqual({})
    expect(validateNewClub(emptyNewClub()).name).toBeTruthy()
    expect(validateNewClub({ name: 'x'.repeat(121), website: '' }).name).toBeTruthy()
  })

  it('refuses a website that is not a URL', () => {
    expect(validateNewClub({ name: 'Torrey', website: 'torrey.com' }).website).toBeTruthy()
    expect(validateNewClub({ name: 'Torrey', website: 'https://torrey.com' })).toEqual({})
  })

  it('counts as started once anything is typed', () => {
    expect(newClubStarted(emptyNewClub())).toBe(false)
    expect(newClubStarted({ name: ' ', website: '' })).toBe(false)
    expect(newClubStarted({ name: '', website: 'h' })).toBe(true)
  })

  it('sends no dates, pays at the club, and passes the server', () => {
    const body = clubRequest({ name: ' Torrey Pines ', website: '' })
    expect(body).toEqual({ name: 'Torrey Pines', website: null, payment_options: ['pay_at_club'] })
    expect(validateProposedClub(body).valid).toBe(true)
  })
})

describe('hostEventCounts', () => {
  it('counts what is ahead, unconfirmed, played and cancelled', () => {
    const e = (event_date: string, status = 'scheduled', confirmed_with_course = false) => ({ event_date, status, confirmed_with_course })
    expect(hostEventCounts([
      e('2026-11-29'), e('2026-11-30'), e('2026-12-05', 'scheduled', true), e('2026-12-06', 'cancelled'), e('2026-11-01', 'completed', true),
    ], '2026-11-30')).toEqual({ unconfirmed: 1, upcoming: 2, played: 2, cancelled: 1 })
  })
})
