import { describe, it, expect, vi } from 'vitest'

// Old-style hosted rounds (hosted_events). Nothing creates one any more — hosts
// post calendar events — so these hold the rules the remaining rounds are kept by.

vi.mock('@/lib/supabase-server', () => ({ createAdminClient: vi.fn() }))

import {
  APPROVABLE_STATUSES,
  canMarkAttendance,
  REJECTABLE_STATUSES,
  canApproveEvent,
  canRejectEvent,
  canUploadProof,
  isMemberVisible,
} from '@/lib/hosts/events'
import { NotificationTemplates } from '@/lib/push'

const today = '2026-08-14'

describe('canApproveEvent', () => {
  it('publishes an event awaiting approval', () => {
    expect(canApproveEvent('pending_approval', '2026-08-20', today)).toEqual({ ok: true })
  })

  it('publishes an event dated today', () => {
    // The round hasn't been played yet — a member can still take a spot in it.
    expect(canApproveEvent('pending_approval', today, today)).toEqual({ ok: true })
  })

  it('refuses an event whose date has passed', () => {
    // Approving would list a round nobody can attend. The reason matters: the
    // admin's way out is a takedown, not a retry, and the route says so.
    expect(canApproveEvent('pending_approval', '2026-08-13', today)).toEqual({
      ok: false,
      reason: 'past_date',
    })
  })

  it('refuses an event that is already live', () => {
    // Re-approving is meaningless, and would reset reviewed_by/reviewed_at on
    // something members are already holding spots in.
    expect(canApproveEvent('upcoming', '2026-08-20', today)).toEqual({ ok: false, reason: 'status' })
  })

  it('refuses events that have already run or been called off', () => {
    for (const status of ['completed', 'pending_credit_approval', 'credits_awarded', 'cancelled']) {
      expect(canApproveEvent(status, '2026-08-20', today)).toEqual({ ok: false, reason: 'status' })
    }
  })

  it('checks the status before the date', () => {
    // A cancelled past event is refused for being cancelled — otherwise the
    // admin is told to "take it down instead" about something already down.
    expect(canApproveEvent('cancelled', '2026-08-01', today)).toEqual({ ok: false, reason: 'status' })
  })

  it('only ever approves out of pending_approval', () => {
    expect([...APPROVABLE_STATUSES]).toEqual(['pending_approval'])
  })
})

describe('canRejectEvent', () => {
  it('takes down an event still waiting for approval', () => {
    expect(canRejectEvent('pending_approval')).toBe(true)
  })

  it('takes down a live event', () => {
    expect(canRejectEvent('upcoming')).toBe(true)
  })

  it('refuses an event that has already run', () => {
    // It happened. A takedown would rewrite history rather than prevent it.
    expect(canRejectEvent('completed')).toBe(false)
    expect(canRejectEvent('pending_credit_approval')).toBe(false)
    expect(canRejectEvent('credits_awarded')).toBe(false)
  })

  it('refuses an event already cancelled', () => {
    expect(canRejectEvent('cancelled')).toBe(false)
  })

  it('covers both pre-run states', () => {
    expect([...REJECTABLE_STATUSES].sort()).toEqual(['pending_approval', 'upcoming'])
  })
})

describe('isMemberVisible', () => {
  it('hides an event awaiting approval', () => {
    // Browse filters to 'upcoming', but a bare id would still resolve on the
    // single-event route — which would make this a listing filter, not a gate.
    expect(isMemberVisible('pending_approval')).toBe(false)
  })

  it('shows every other state', () => {
    for (const status of ['upcoming', 'completed', 'pending_credit_approval', 'credits_awarded', 'cancelled']) {
      expect(isMemberVisible(status)).toBe(true)
    }
  })
})

describe('canUploadProof on a pending event', () => {
  it('refuses proof for an event that was never published', () => {
    // Nothing ran, so there is nothing to claim credit for — including on a
    // pending event whose date has since gone by.
    expect(canUploadProof('pending_approval', '2026-08-20', today)).toBe(false)
    expect(canUploadProof('pending_approval', '2026-08-01', today)).toBe(false)
  })
})

describe('canMarkAttendance', () => {
  // The host ticks who played from the same row they upload the photo on, so the
  // two windows have to be the same one: a checkbox the server would refuse is
  // worse than no checkbox, and a photo with no attendance beside it is the job
  // half done.
  const cases: [string, string][] = [
    ['upcoming', '2026-08-20'],
    ['upcoming', today],
    ['upcoming', '2026-08-01'],
    ['completed', '2026-08-01'],
    ['pending_credit_approval', '2026-08-01'],
    ['credits_awarded', '2026-08-01'],
    ['cancelled', '2026-08-01'],
    ['pending_approval', '2026-08-01'],
  ]

  it('opens exactly when the proof upload does', () => {
    for (const [status, date] of cases) {
      expect(canMarkAttendance(status, date, today)).toBe(
        canUploadProof(status, date, today),
      )
    }
  })

  it('is shut until the round has happened', () => {
    expect(canMarkAttendance('upcoming', '2026-08-20', today)).toBe(false)
    expect(canMarkAttendance('upcoming', today, today)).toBe(true)
  })

  it('is shut on a round that never ran', () => {
    // Nobody played a round that was never published or was taken down.
    expect(canMarkAttendance('pending_approval', '2026-08-01', today)).toBe(false)
    expect(canMarkAttendance('cancelled', '2026-08-01', today)).toBe(false)
  })

  it('stays open while the credit is still being decided', () => {
    // A host correcting the list after sending the photo is the ordinary case.
    expect(canMarkAttendance('pending_credit_approval', '2026-08-01', today)).toBe(true)
  })
})

describe('NotificationTemplates for the gate', () => {
  it('tells the host their event is now live', () => {
    const payload = NotificationTemplates.hostedEventApproved('Aviara Golf Club', '2026-08-20')

    expect(payload.body).toContain('Aviara Golf Club')
    expect(payload.body).toContain('2026-08-20')
    expect(payload.url).toBe('/host/rounds')
  })

})
