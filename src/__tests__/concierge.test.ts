import { describe, it, expect } from 'vitest'
import {
  MAX_QUESTION_CHARS,
  htmlToText,
  ignoreReason,
  questionText,
  replySubject,
  senderAddress,
  senderName,
  threadingHeaders,
} from '@/lib/concierge/inbound'
import { calendarDigest, eventLine, fullDate, multiFoursomeDayLines, type DigestEvent, type DigestRegistration } from '@/lib/concierge/digest'
import { conciergeUserMessage, parseDecision } from '@/lib/concierge/prompt'
import { replyHtml } from '@/lib/concierge/handle'

const OWN = ['LinkUp Golf <info@linkup.golf>', 'LinkUp Golf <notifications@linkup.golf>']

describe('senderAddress / senderName', () => {
  it('reads the address out of a display name, lower-cased', () => {
    expect(senderAddress('Dana Smith <Dana.Smith@Example.com>')).toBe('dana.smith@example.com')
    expect(senderAddress('dana@example.com')).toBe('dana@example.com')
    expect(senderAddress('"Smith, Dana" <dana@example.com>')).toBe('dana@example.com')
  })
  it('is null without an address', () => {
    expect(senderAddress('')).toBeNull()
    expect(senderAddress(null)).toBeNull()
    expect(senderAddress('Dana Smith')).toBeNull()
  })
  it('reads the display name', () => {
    expect(senderName('Dana Smith <dana@example.com>')).toBe('Dana Smith')
    expect(senderName('"Dana Smith" <dana@example.com>')).toBe('Dana Smith')
    expect(senderName('dana@example.com')).toBeNull()
  })
})

describe('ignoreReason', () => {
  const ok = { from: 'Dana <dana@example.com>', headers: {}, ownAddresses: OWN }

  it('lets a person writing in through', () => {
    expect(ignoreReason(ok)).toBeNull()
  })
  it('lets other linkup.golf people through (Greg tests from his own address)', () => {
    expect(ignoreReason({ ...ok, from: 'Greg <greg@linkup.golf>' })).toBeNull()
  })
  it("ignores our own sending addresses", () => {
    expect(ignoreReason({ ...ok, from: 'info@linkup.golf' })).toBe('own-address')
    expect(ignoreReason({ ...ok, from: 'LinkUp <notifications@linkup.golf>' })).toBe('own-address')
  })
  it('ignores machines', () => {
    expect(ignoreReason({ ...ok, from: 'MAILER-DAEMON@googlemail.com' })).toBe('automated-sender')
    expect(ignoreReason({ ...ok, from: 'no-reply@club.com' })).toBe('automated-sender')
    expect(ignoreReason({ ...ok, headers: { 'Auto-Submitted': 'auto-replied' } })).toBe('auto-reply')
    expect(ignoreReason({ ...ok, headers: { 'auto-submitted': 'no' } })).toBeNull()
    expect(ignoreReason({ ...ok, headers: { 'X-Autoreply': 'yes' } })).toBe('auto-reply')
    expect(ignoreReason({ ...ok, headers: { Precedence: 'bulk' } })).toBe('bulk')
    expect(ignoreReason({ ...ok, headers: { 'List-Unsubscribe': '<mailto:x@y.z>' } })).toBe('bulk')
  })
  it('needs the routing header when a secret is set', () => {
    expect(ignoreReason({ ...ok, routingSecret: 's3cret' })).toBe('routing-secret')
    expect(ignoreReason({ ...ok, routingSecret: 's3cret', headers: { 'X-LinkUp-Concierge': 'wrong' } })).toBe('routing-secret')
    expect(ignoreReason({ ...ok, routingSecret: 's3cret', headers: { 'x-linkup-concierge': 's3cret' } })).toBeNull()
  })
  it('ignores mail with no sender', () => {
    expect(ignoreReason({ ...ok, from: null })).toBe('no-sender')
  })
})

describe('questionText', () => {
  it('prefers the text part', () => {
    expect(questionText({ text: 'Is there room on the 17th?', html: '<p>other</p>' })).toBe('Is there room on the 17th?')
  })
  it('falls back to the HTML, as text', () => {
    expect(questionText({ text: '', html: '<div>Hi&nbsp;there<br>When do I play?</div><style>p{}</style>' })).toBe('Hi there\nWhen do I play?')
  })
  it('caps a long email', () => {
    const long = 'x'.repeat(MAX_QUESTION_CHARS + 50)
    const out = questionText({ text: long })
    expect(out.startsWith('x'.repeat(MAX_QUESTION_CHARS))).toBe(true)
    expect(out).toContain('cut')
  })
  it('htmlToText decodes entities', () => {
    expect(htmlToText('<p>Tom &amp; Jerry</p>')).toBe('Tom & Jerry')
  })
})

describe('replySubject / threadingHeaders', () => {
  it('prefixes Re: once', () => {
    expect(replySubject('Tee time')).toBe('Re: Tee time')
    expect(replySubject('RE: Tee time')).toBe('RE: Tee time')
    expect(replySubject('')).toBe('Re: Your question for LinkUp Golf')
  })
  it('threads under the question', () => {
    expect(threadingHeaders('<abc@mail.gmail.com>', '')).toEqual({
      'In-Reply-To': '<abc@mail.gmail.com>',
      References: '<abc@mail.gmail.com>',
    })
    expect(threadingHeaders('abc@x', '<old@x>')).toEqual({ 'In-Reply-To': '<abc@x>', References: '<old@x> <abc@x>' })
    expect(threadingHeaders(null, null)).toEqual({})
  })
})

const event = (over: Partial<DigestEvent> = {}): DigestEvent => ({
  id: 'e1',
  event_date: '2026-12-17',
  tee_time: '12:08:00',
  actual_tee_time: null,
  foursomes: 1,
  price: 120,
  host_member_id: 'greg',
  confirmed_with_course: true,
  venue: 'Aviara Golf Club',
  city: 'Carlsbad',
  joinableUntil: '2027-01-28',
  ...over,
})
const reg = (over: Partial<DigestRegistration> = {}): DigestRegistration => ({
  event_id: 'e1',
  member_id: 'sam',
  guests: 0,
  status: 'joined',
  awaiting_confirmation: false,
  ...over,
})
const names = new Map([
  ['greg', 'Greg Lipper'],
  ['sam', 'Sam Sailors'],
  ['dana', 'Dana Smith'],
])

describe('fullDate', () => {
  it('includes the weekday and the year', () => {
    expect(fullDate('2026-12-17')).toBe('Thursday, December 17, 2026')
  })
})

describe('eventLine', () => {
  it('says when, where, slots and who', () => {
    const line = eventLine(event(), [reg()], names)
    expect(line).toContain('Thursday, December 17, 2026, 12:08 PM')
    expect(line).toContain('Aviara Golf Club (Carlsbad)')
    expect(line).toContain('1 foursome')
    expect(line).toContain('confirmed with the course')
    expect(line).toContain('$120 per player')
    expect(line).toContain('2 of 4 slots open')
    expect(line).toContain('playing: Greg Lipper (host), Sam Sailors')
  })
  it('uses the actual tee time, shows guests, waitlist, full and tentative', () => {
    const regs = [reg({ guests: 1 }), reg({ member_id: 'dana' }), reg({ member_id: 'x', status: 'waitlisted' })]
    const line = eventLine(event({ actual_tee_time: '12:15:00', confirmed_with_course: false }), regs, names)
    expect(line).toContain('12:15 PM')
    expect(line).toContain('tentative')
    expect(line).toContain('Sam Sailors (+1 guest)')
    expect(line).toContain('full (4 slots)')
    expect(line).toContain('1 on the waitlist')
  })
  it('marks a late request and an event not yet open', () => {
    const line = eventLine(event({ event_date: '2027-02-10' }), [reg({ awaiting_confirmation: true })], names)
    expect(line).toContain('Sam Sailors (request awaiting confirmation)')
    expect(line).toContain('opens for joining on Thursday, January 28, 2027')
  })
  it('says which guests the event takes, and its community', () => {
    const line = eventLine(event({ community: 'San Diego', guestRule: 'welcome, 2 per member' }), [], names)
    expect(line).toContain('San Diego community')
    expect(line).toContain('guests: welcome, 2 per member')
  })
  it('a multi-foursome event says so', () => {
    expect(eventLine(event({ foursomes: 2 }), [], names)).toContain('2 foursomes · confirmed with the course · $120 per player · 7 of 8 slots open')
  })
})

describe('calendarDigest', () => {
  const base = {
    today: '2026-11-29',
    askerName: 'Sam Sailors',
    events: [event({ id: 'e2', event_date: '2026-12-20' }), event()],
    registrations: [reg(), reg({ event_id: 'e2', status: 'waitlisted' }), reg({ event_id: 'e2', member_id: 'dana', status: 'cancelled' })],
    names,
  }
  it("lists the asker's rounds and every event in date order", () => {
    const text = calendarDigest({ ...base, askerId: 'sam' })
    expect(text).toContain('Today is Sunday, November 29, 2026')
    expect(text).toContain('THE MEMBER WHO WROTE: Sam Sailors')
    expect(text).toContain('- Thursday, December 17, 2026, 12:08 PM at Aviara Golf Club: playing')
    expect(text).toContain('- Sunday, December 20, 2026, 12:08 PM at Aviara Golf Club: on the waitlist')
    expect(text.indexOf('December 17, 2026, 12:08 PM · ')).toBeLessThan(text.indexOf('December 20, 2026, 12:08 PM · '))
    expect(text).not.toContain('Dana Smith')
  })
  it('a host is hosting; nobody signed up says none', () => {
    expect(calendarDigest({ ...base, askerId: 'greg' })).toContain(': hosting')
    expect(calendarDigest({ ...base, askerId: 'dana' })).toContain("THEIR ROUNDS FROM TODAY ON:\n- none")
  })
  it('an empty calendar says so', () => {
    expect(calendarDigest({ ...base, askerId: 'sam', events: [], registrations: [] })).toContain('- none posted')
  })
})

describe('multiFoursomeDayLines', () => {
  const regs = new Map<string, DigestRegistration[]>([['a', [reg({ event_id: 'a' })]]])
  it('groups separate single-foursome tee times on one day at one venue', () => {
    const lines = multiFoursomeDayLines(
      [
        event({ id: 'a', event_date: '2026-12-04', tee_time: '12:00:00' }),
        event({ id: 'b', event_date: '2026-12-04', tee_time: '12:25:00' }),
        event({ id: 'c', event_date: '2026-12-05' }),
      ],
      regs,
    )
    expect(lines).toEqual([
      '- Friday, December 4, 2026 at Aviara Golf Club: 2 foursomes (tee times 12:00 PM, 12:25 PM), 5 of 8 slots open',
    ])
  })
  it('counts one event with 2 foursomes, and keeps venues apart', () => {
    const lines = multiFoursomeDayLines(
      [
        event({ id: 'x', foursomes: 2, host_member_id: null }),
        event({ id: 'y', venue: 'Torrey Pines' }),
        event({ id: 'z', venue: 'Other Club' }),
      ],
      new Map(),
    )
    expect(lines).toEqual(['- Thursday, December 17, 2026 at Aviara Golf Club: 2 foursomes (tee time 12:08 PM), 8 of 8 slots open'])
  })
  it('appears in the digest', () => {
    const text = calendarDigest({
      today: '2026-11-29', askerId: 'sam', askerName: 'Sam', names,
      events: [event({ id: 'a' }), event({ id: 'b', tee_time: '12:17:00' })],
      registrations: [],
    })
    expect(text).toContain('MULTI-FOURSOME GROUP DAYS')
    expect(text).toContain('2 foursomes (tee times 12:08 PM, 12:17 PM)')
  })
})

describe('conciergeUserMessage', () => {
  it('fences the member email off from the calendar', () => {
    const msg = conciergeUserMessage({ digest: 'CAL', senderName: 'Sam', subject: 'Hi', question: 'When do I play?' })
    expect(msg.startsWith('CAL')).toBe(true)
    expect(msg).toContain('<member_email>\nFrom: Sam\nSubject: Hi\n\nWhen do I play?\n</member_email>')
  })
})

describe('parseDecision', () => {
  it('reads a valid answer', () => {
    expect(parseDecision('{"action":"answer","reply":" Hi Sam ","note_for_staff":""}')).toEqual({
      action: 'answer',
      reply: 'Hi Sam',
      note_for_staff: '',
    })
  })
  it('allows an empty reply only for no_reply', () => {
    expect(parseDecision('{"action":"no_reply","reply":"","note_for_staff":""}')?.action).toBe('no_reply')
    expect(parseDecision('{"action":"answer","reply":"","note_for_staff":""}')).toBeNull()
  })
  it('rejects anything else', () => {
    expect(parseDecision('not json')).toBeNull()
    expect(parseDecision('{"action":"book","reply":"x"}')).toBeNull()
    expect(parseDecision('null')).toBeNull()
  })
})

describe('replyHtml', () => {
  it('escapes and keeps paragraphs', () => {
    const html = replyHtml('Hi <Sam>,\n\nYou play at 12:08 PM.\nSee you!')
    expect(html).toContain('Hi &lt;Sam&gt;,')
    expect(html).toContain('You play at 12:08 PM.<br>See you!')
    expect(html.match(/<p /g)?.length).toBe(2)
  })
})
