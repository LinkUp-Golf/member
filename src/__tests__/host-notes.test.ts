import { describe, it, expect } from 'vitest'
import {
  HOST_NOTES_SUBJECT, hostNotesDue, hostNotesEmail, isHostNotesSubject, parseSorted, referenceIn, replyText,
  thankYouEmail, tidyPassage,
} from '@/lib/host-notes/rules'
import { isOwnerEmail } from '@/lib/auth/owner'

const TZ = 'America/Los_Angeles'
const players = [
  { member_id: 'a', name: 'Dana Smith' },
  { member_id: 'b', name: 'Tom Jones' },
  { member_id: null, name: 'Sam <Guest>' },
]
const TOKEN = '0123456789abcdef'

describe('hostNotesDue', () => {
  const due = (iso: string, tees = ['12:08:00']) => hostNotesDue('2027-01-05', tees, TZ, new Date(iso))
  it('is due five hours after the tee time, that evening', () => {
    expect(due('2027-01-06T01:07:00Z')).toBe(false) // 5:07 PM
    expect(due('2027-01-06T01:08:00Z')).toBe(true)
    expect(due('2027-01-06T07:59:00Z')).toBe(true) // 11:59 PM
    expect(due('2027-01-06T08:00:00Z')).toBe(false) // the next day
  })
  it('waits for the last of the day’s tee times', () => {
    expect(due('2027-01-06T01:20:00Z', ['12:35:00', '12:08:00'])).toBe(false)
    expect(due('2027-01-06T01:35:00Z', ['12:35:00', '12:08:00'])).toBe(true)
  })
  it('goes at 9 PM at the latest', () => {
    expect(due('2027-01-06T04:59:00Z', ['17:30:00'])).toBe(false)
    expect(due('2027-01-06T05:00:00Z', ['17:30:00'])).toBe(true)
  })
  it('doesn’t start before the first announced round', () => {
    expect(hostNotesDue('2027-01-03', ['12:08:00'], TZ, new Date('2027-01-04T02:00:00Z'))).toBe(false)
    expect(hostNotesDue('2027-01-04', ['12:08:00'], TZ, new Date('2027-01-05T02:00:00Z'))).toBe(true)
  })
  it('is never due without a tee time', () => expect(due('2027-01-06T05:00:00Z', [])).toBe(false))
})

describe('hostNotesEmail', () => {
  const email = hostNotesEmail({ hostFirstName: 'Greg', players, token: TOKEN, unsubscribeUrl: 'https://x.test/u?t=1' })
  it('greets the host and names the players first', () => {
    expect(email.text).toMatch(/^Dear Greg,\n\nYou played with Dana Smith, Tom Jones and Sam <Guest> today\./)
    expect(email.html).toContain('<strong>Sam &lt;Guest&gt;</strong>')
  })
  it('doesn’t claim they played together when it’s more than a foursome', () => {
    const many = [...players, { member_id: 'd', name: 'Ann Lee' }]
    expect(hostNotesEmail({ hostFirstName: '', players: many, token: TOKEN, unsubscribeUrl: 'x' }).text)
      .toMatch(/^Dear Host,\n\nHere is who played today: Dana Smith, Tom Jones, Sam <Guest> and Ann Lee\./)
  })
  it('carries a reference that a reply can be matched by, in text and HTML', () => {
    expect(referenceIn(email.text)).toBe(TOKEN)
    expect(referenceIn(replyText({ html: email.html }))).toBe(TOKEN)
    expect(referenceIn(`Great day\n\n> ${email.text.replace(/\n/g, '\n> ')}`)).toBe(TOKEN)
  })
})

describe('recognising a reply', () => {
  it('by subject when the quoted email was removed', () => {
    expect(isHostNotesSubject(`Re: ${HOST_NOTES_SUBJECT}`)).toBe(true)
    expect(isHostNotesSubject('Tee time?')).toBe(false)
    expect(isHostNotesSubject(null)).toBe(false)
  })
  it('leaves an ordinary question alone', () => expect(referenceIn('What time is my tee time?')).toBeNull())
})

describe('thankYouEmail', () => {
  const base = { hostFirstName: 'Greg', token: TOKEN, unsubscribeUrl: 'https://x.test/u' }
  it('lists the introductions and leaves them to the host', () => {
    const { text, html } = thankYouEmail({ ...base, introductions: [{ person: 'Dana Smith', text: 'Judy <needs> a PT' }] })
    expect(text).toContain('- For Dana Smith: Judy <needs> a PT')
    expect(text).toContain('entirely up to you')
    expect(html).toContain('Judy &lt;needs&gt; a PT')
    expect(referenceIn(text)).toBe(TOKEN)
  })
  it('says nothing about introductions when there are none', () => {
    expect(thankYouEmail({ ...base, introductions: [] }).text).not.toMatch(/introduc|should meet/)
  })
})

describe('tidyPassage', () => {
  it('joins lines the mail client wrapped and drops quote marks', () => {
    expect(tidyPassage('Wants to build a global network of business builders who\n> golf. And more')).toBe(
      'Wants to build a global network of business builders who golf. And more',
    )
  })
  it('joins a short piece broken mid-sentence', () => expect(tidyPassage('Jeff Jones\nwould be a good member')).toBe('Jeff Jones would be a good member'))
  it('keeps line breaks the host made', () => expect(tidyPassage('Loves sailing\nTwo kids')).toBe('Loves sailing\nTwo kids'))
})

describe('parseSorted', () => {
  const body = '> Dana Smith:\nShe’s opening a second\n> office in Reno.\nTom loves sailing and Judy needs a good broker. Bob was funny. Dana wants to meet a CPA.'
  const parse = (o: object, kept?: { index: number; text: string }[]) =>
    parseSorted(JSON.stringify({ notes: [], introductions: [], unsorted: [], not_there: [], ...o }), players, body, kept)
  it('keeps the host’s words, one note per person', () => {
    expect(parse({
      notes: [
        { player: 2, text: 'loves sailing' },
        { player: 1, text: "She's opening a second office in Reno." },
        { player: 1, text: 'Dana wants to meet a CPA.' },
      ],
      unsorted: ['Bob was funny.'],
      not_there: [3, 3, 9],
    })).toEqual({
      notes: [
        { index: 0, text: "She's opening a second office in Reno.\nDana wants to meet a CPA." },
        { index: 1, text: 'loves sailing' },
      ],
      introductions: [],
      unsorted: ['Bob was funny.'],
      notThere: [2],
    })
  })
  it('keeps introductions apart, naming only somebody the host named', () => {
    const intro = { player: 2, kind: 'introduction', text: 'Judy needs a good broker.' }
    expect(parse({ introductions: [{ ...intro, who: 'Judy' }] })?.introductions).toEqual([{ index: 1, who: 'Judy', kind: 'introduction', text: intro.text }])
    expect(parse({ introductions: [{ ...intro, who: 'Judy Garland', kind: 'odd' }] })?.introductions).toEqual([{ index: 1, who: '', kind: 'introduction', text: intro.text }])
  })
  it('never files words the host didn’t write, or a person not on the list', () => {
    expect(parse({
      notes: [{ player: 1, text: 'Dana is expanding.' }, { player: 7, text: 'Bob was funny.' }],
      introductions: [{ player: 1, who: 'Al', kind: 'host_lead', text: 'Al would host.' }],
    })).toEqual({ notes: [], introductions: [], unsorted: ['Dana is expanding.', 'Bob was funny.', 'Al would host.'], notThere: [] })
  })
  it('drops what an earlier reply already gave, for that person only', () => {
    const notes = [{ player: 2, text: 'loves sailing' }]
    expect(parse({ notes }, [{ index: 1, text: 'Tom loves  sailing.' }])?.notes).toEqual([])
    expect(parse({ notes }, [{ index: 0, text: 'loves sailing' }])?.notes).toHaveLength(1)
  })
  it('is null when unreadable', () => {
    expect(parseSorted('nope', players, body)).toBeNull()
    expect(parse({ introductions: null })).toBeNull()
  })
})

describe('isOwnerEmail', () => {
  it('is Greg’s address only', () => {
    expect(isOwnerEmail(' Greg@LinkUp.golf ')).toBe(true)
    expect(isOwnerEmail('info@linkup.golf')).toBe(false)
    expect(isOwnerEmail(null)).toBe(false)
  })
})
