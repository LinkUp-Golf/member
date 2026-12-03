import { describe, expect, it } from 'vitest'
import {
  contactCsv,
  contactCsvFilename,
  contactGroups,
  contactListDue,
  contactListHtml,
  csvCell,
  guestPerson,
  nextDay,
  sortPeople,
  worthSending,
  type ContactPerson,
} from '@/lib/events/contact-list'
import { renderNotificationEmail } from '@/lib/email/template'

const TZ = 'America/Los_Angeles'
const person = (over: Partial<ContactPerson> = {}): ContactPerson => ({
  memberId: 'm1',
  firstName: 'Dana',
  lastName: 'Smith',
  title: 'CFO',
  organization: 'Acme',
  linkedin: 'https://linkedin.com/in/dana',
  email: 'dana@example.com',
  ...over,
})

describe('contactListDue', () => {
  it('waits until 9 AM venue time the next day', () => {
    // 2026-12-02 08:59 PST = 16:59 UTC
    expect(contactListDue('2026-12-01', TZ, new Date('2026-12-02T16:59:00Z'))).toBe(false)
    expect(contactListDue('2026-12-01', TZ, new Date('2026-12-02T17:00:00Z'))).toBe(true)
  })
  it('never on the day itself, and never two days later', () => {
    expect(contactListDue('2026-12-01', TZ, new Date('2026-12-01T22:00:00Z'))).toBe(false)
    expect(contactListDue('2026-12-01', TZ, new Date('2026-12-03T18:00:00Z'))).toBe(false)
  })
  it('crosses a month', () => expect(nextDay('2026-11-30')).toBe('2026-12-01'))
})

describe('contactGroups', () => {
  const events = [
    { id: 'e1', course_id: 'c1', event_date: '2026-12-01', host_member_id: 'host' },
    { id: 'e2', course_id: 'c1', event_date: '2026-12-01', host_member_id: 'host' },
    { id: 'e3', course_id: 'c2', event_date: '2026-12-01', host_member_id: null },
  ]
  it('one list per venue-day with the host, joined players and named guests', () => {
    const groups = contactGroups(events, [
      { event_id: 'e1', member_id: 'a', status: 'joined', guest_names: ['Pat Lee', ' '] },
      { event_id: 'e2', member_id: 'b', status: 'joined' },
      { event_id: 'e2', member_id: 'a', status: 'joined' },
      { event_id: 'e1', member_id: 'gone', status: 'cancelled' },
      { event_id: 'e1', member_id: 'wait', status: 'waitlisted' },
      { event_id: 'e1', member_id: 'late', status: 'joined', awaiting_confirmation: true },
      { event_id: 'e3', member_id: 'c', status: 'joined' },
    ])
    expect(groups).toHaveLength(2)
    const aviara = groups.find(g => g.courseId === 'c1')!
    expect(aviara.eventIds).toEqual(['e1', 'e2'])
    expect(aviara.memberIds.sort()).toEqual(['a', 'b', 'host'])
    expect(aviara.guestNames).toEqual(['Pat Lee'])
    expect(groups.find(g => g.courseId === 'c2')!.memberIds).toEqual(['c'])
  })
})

describe('worthSending', () => {
  it('needs two people and someone to email', () => {
    expect(worthSending([person()])).toBe(false)
    expect(worthSending([person(), person({ memberId: 'm2' })])).toBe(true)
    expect(worthSending([guestPerson('A B'), guestPerson('C D')])).toBe(false)
  })
})

describe('CSV', () => {
  it('has the columns asked for, one row each', () => {
    const csv = contactCsv([person()])
    expect(csv.split('\r\n')[0]).toBe('First name,Last name,Title,Organization,LinkedIn profile URL,Email')
    expect(csv.split('\r\n')[1]).toBe('Dana,Smith,CFO,Acme,https://linkedin.com/in/dana,dana@example.com')
  })
  it('quotes commas and quotes, and defuses formulas', () => {
    expect(csvCell('Acme, Inc.')).toBe('"Acme, Inc."')
    expect(csvCell('The "Best"')).toBe('"The ""Best"""')
    expect(csvCell('=HYPERLINK("x")')).toBe(`"'=HYPERLINK(""x"")"`)
  })
  it('names the file by venue and date', () => {
    expect(contactCsvFilename('Park Hyatt / Aviara', '2026-12-01')).toBe('LinkUp players - Park Hyatt Aviara - 2026-12-01.csv')
  })
})

describe('the email', () => {
  it('sorts by last name and splits a guest name', () => {
    const sorted = sortPeople([person({ lastName: 'Zed' }), person({ lastName: 'Adams' })])
    expect(sorted.map(p => p.lastName)).toEqual(['Adams', 'Zed'])
    expect(guestPerson('Mary Ann Jones')).toMatchObject({ firstName: 'Mary', lastName: 'Ann Jones', memberId: null })
  })
  it('lists everyone, escaped, inside the one template', () => {
    const detailsHtml = contactListHtml([person({ organization: '<b>Acme</b>', linkedin: 'linkedin.com/in/x' })])
    expect(detailsHtml).toContain('&lt;b&gt;Acme&lt;/b&gt;')
    expect(detailsHtml).toContain('https://linkedin.com/in/x')
    const { html, text } = renderNotificationEmail({
      heading: 'Thanks for playing yesterday!',
      body: 'Here is the list.',
      detailsHtml,
      detailsText: 'Dana Smith',
      ctaUrl: 'https://app.linkup.golf/calendar',
      ctaLabel: 'Book your next round',
      logoUrl: 'https://app.linkup.golf/logo.png',
      settingsUrl: 'https://app.linkup.golf/more/settings',
      unsubscribeUrl: '',
    })
    expect(html).toContain('mailto:dana@example.com')
    expect(text).toContain('Dana Smith')
  })
})

describe('the notice on booking confirmations', () => {
  it('is at the bottom of every confirmation email, and never in the push', async () => {
    const { NotificationTemplates } = await import('@/lib/push')
    const { renderNotification } = await import('@/lib/email/send')
    const { CONTACT_LIST_NOTICE } = await import('@/lib/events/contact-list')
    const payloads = [
      NotificationTemplates.eventJoined('Aviara', 'Sat', '8:30 AM', true),
      NotificationTemplates.eventJoined('Aviara', 'Sat', '8:30 AM', false),
      NotificationTemplates.eventLateRequest('Aviara', 'Sat', '8:30 AM', 'Held.'),
      NotificationTemplates.eventRequestConfirmed('Aviara', 'Sat', '8:30 AM'),
      NotificationTemplates.bookingConfirmed('Aviara', 'Sat', '8:30 AM', { players: ['Dana'], payAtClub: true }),
    ]
    for (const p of payloads) {
      expect(p.body).not.toContain('contact information')
      const { html, text } = renderNotification(p, 'dana@example.com')
      expect(text).toContain(CONTACT_LIST_NOTICE)
      expect(html).toContain('LinkUp Golf sends the contact information of each player')
      expect(html.indexOf('LinkUp Golf sends the contact')).toBeGreaterThan(html.indexOf(p.cta as string))
    }
  })
})

describe('missing details', () => {
  it('names each blank field in the list’s words', async () => {
    const { missingContactFields } = await import('@/lib/events/contact-list')
    expect(missingContactFields(person())).toEqual([])
    expect(missingContactFields(person({ title: ' ', linkedin: '' }))).toEqual(['title', 'LinkedIn profile URL'])
  })
  it('tells admins what to add and where', async () => {
    const { NotificationTemplates } = await import('@/lib/push')
    const p = NotificationTemplates.playerContactMissingForAdmins('Dana Smith', 'Aviara', 'Saturday, December 6', ['title', 'LinkedIn profile URL'])
    expect(p.body).toContain('with no title and LinkedIn profile URL')
    expect(p.body).toContain('GHL')
  })
})

describe('personName', () => {
  it('lowers a name stored in capitals, keeps a mixed-case one', async () => {
    const { personName, guestPerson } = await import('@/lib/events/contact-list')
    expect(personName('JAMES')).toBe('James')
    expect(personName('LEE-SMITH')).toBe('Lee-Smith')
    expect(personName('james')).toBe('James')
    expect(personName('McBride')).toBe('McBride')
    expect(personName('  ')).toBe('')
    expect(guestPerson('PAT LEE')).toMatchObject({ firstName: 'Pat', lastName: 'Lee' })
  })
})
