import { describe, expect, it } from 'vitest'
import {
  dayEmailAddresses,
  dayEmailAudience,
  dayEmailProblem,
  dayEvents,
  draftDayEmail,
  pushBody,
  type DayEmailEvent,
  type DayEmailRegistration,
} from '@/lib/events/day-email'
import { renderNotificationEmail } from '@/lib/email/template'

const ev = (over: Partial<DayEmailEvent> = {}): DayEmailEvent => ({
  id: 'e1', course_id: 'c1', event_date: '2026-12-05', tee_time: '12:08:00', actual_tee_time: null,
  host_member_id: 'host', status: 'scheduled', ...over,
})
const reg = (member_id: string, status = 'joined', event_id = 'e1', guest_names: string[] | null = null): DayEmailRegistration =>
  ({ event_id, member_id, status, guest_names })

describe('dayEvents', () => {
  const events = [ev(), ev({ id: 'e2', course_id: 'c2' }), ev({ id: 'e3', status: 'cancelled' }), ev({ id: 'e4', event_date: '2026-12-06' })]
  it('keeps the day’s events that are going ahead', () => {
    expect(dayEvents(events, '2026-12-05').map(e => e.id)).toEqual(['e1', 'e2'])
  })
  it('narrows to the venues asked for', () => {
    expect(dayEvents(events, '2026-12-05', ['c2']).map(e => e.id)).toEqual(['e2'])
  })
})

describe('dayEmailAudience', () => {
  it('is the host and everyone signed up, once each', () => {
    const a = dayEmailAudience([ev(), ev({ id: 'e2' })], [reg('a'), reg('host'), reg('a', 'joined', 'e2'), reg('x', 'cancelled')], false)
    expect(a.memberIds.sort()).toEqual(['a', 'host'])
  })
  it('leaves the waitlist out unless asked, and says how many', () => {
    const regs = [reg('a'), reg('w', 'waitlisted')]
    expect(dayEmailAudience([ev()], regs, false)).toMatchObject({ memberIds: ['host', 'a'], waitlistLeftOut: 1, waitlistedIds: [] })
    expect(dayEmailAudience([ev()], regs, true)).toMatchObject({ memberIds: ['host', 'a', 'w'], waitlistedIds: ['w'], waitlistLeftOut: 0 })
  })
  it('counts someone playing in one event and waiting in another as playing', () => {
    const a = dayEmailAudience([ev(), ev({ id: 'e2' })], [reg('a'), reg('a', 'waitlisted', 'e2')], true)
    expect(a.waitlistedIds).toEqual([])
  })
  it('lists named guests of players, not of the waitlist', () => {
    const a = dayEmailAudience([ev()], [reg('a', 'joined', 'e1', ['Pat Lee', ' ']), reg('w', 'waitlisted', 'e1', ['Sam'])], true)
    expect(a.guestNames).toEqual(['Pat Lee'])
  })
  it('ignores registrations for other events', () => {
    expect(dayEmailAudience([ev({ host_member_id: null })], [reg('z', 'joined', 'other')], true).memberIds).toEqual([])
  })
})

describe('draftDayEmail', () => {
  it('names the venue, the day and the tee time', () => {
    const d = draftDayEmail('rain_delay', '2026-12-05', ['Park Hyatt Aviara'], ['12:08:00'])
    expect(d.subject).toBe('Rain delay: Park Hyatt Aviara, Saturday, December 5')
    expect(d.message).toContain('(tee time 12:08 PM)')
  })
  it('lists several venues and tee times', () => {
    const d = draftDayEmail('course_closed', '2026-12-05', ['A', 'B', 'A'], ['13:00:00', '12:08:00'])
    expect(d.subject).toContain('A and B')
    expect(d.message).toContain('(tee times 12:08 PM, 1:00 PM)')
  })
  it('leaves a gap to fill on a tee time change, which blocks sending', () => {
    const d = draftDayEmail('tee_time_change', '2026-12-05', ['A'], ['12:08:00'])
    expect(d.message).toContain('from 12:08 PM to [NEW TIME]')
    expect(dayEmailProblem(d.subject, d.message)).toMatch(/brackets/)
    expect(dayEmailProblem(d.subject, d.message.replace('[NEW TIME]', '1:30 PM'))).toBeNull()
  })
})

describe('dayEmailProblem', () => {
  it('needs a subject and a message', () => {
    expect(dayEmailProblem(' ', 'x')).toMatch(/subject/)
    expect(dayEmailProblem('s', ' ')).toMatch(/message/)
    expect(dayEmailProblem('s', 'x')).toBeNull()
  })
})

describe('pushBody', () => {
  it('skips the greeting and keeps it short', () => {
    expect(pushBody('Hi everyone,\n\nThe course is closed today.\n\nThe team')).toBe('The course is closed today.')
    expect(pushBody('x'.repeat(300)).length).toBe(160)
  })
})

describe('email body line breaks', () => {
  it('keeps the admin’s paragraphs, and still escapes', () => {
    const { html } = renderNotificationEmail({
      heading: 'h', body: 'Hi <all>,\n\nClosed.', ctaUrl: 'https://x.test', ctaLabel: 'Go',
      logoUrl: 'https://x.test/l.png', settingsUrl: 'https://x.test/s', unsubscribeUrl: '',
    })
    expect(html).toContain('Hi &lt;all&gt;,<br /><br />Closed.')
  })
})

describe('dayEmailAddresses', () => {
  it('always copies greg@linkup.golf, once, whatever the case', () => {
    expect(dayEmailAddresses(['a@x.com'])).toEqual(['a@x.com', 'greg@linkup.golf'])
    expect(dayEmailAddresses(['Greg@LinkUp.golf', 'a@x.com'], ['greg@linkup.golf'])).toEqual(['Greg@LinkUp.golf', 'a@x.com'])
  })
  it('goes to greg@linkup.golf even with no player addresses', () => {
    expect(dayEmailAddresses([])).toEqual(['greg@linkup.golf'])
  })
})

describe('the CPO draft', () => {
  it('is Greg’s wording, and can’t go out with the holes left blank', () => {
    const d = draftDayEmail('cart_path_only', '2026-12-05', ['Park Hyatt Aviara'], ['12:08:00'])
    expect(d.subject).toBe('Cart path only: Park Hyatt Aviara, Saturday, December 5')
    expect(d.message).toBe('Hi Everyone,\n\nThe course informed us that holes ___, ___, and ___ will be cart path only today. Based on this, you have the option to cancel without penalty. Please confirm if you would like to cancel or play.\n\nHope to see you on the first tee!')
    expect(dayEmailProblem(d.subject, d.message)).toMatch(/blanks/)
    expect(dayEmailProblem(d.subject, d.message.replace('___, ___, and ___', '3, 7, and 12'))).toBeNull()
  })
})
