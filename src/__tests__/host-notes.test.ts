import { describe, it, expect } from 'vitest'
import {
  HOST_NOTES_SUBJECT, hostNotesDue, hostNotesEmail, isHostNotesSubject, parseSorted, referenceIn, replyText,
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
  it('is never due without a tee time', () => expect(due('2027-01-06T05:00:00Z', [])).toBe(false))
})

describe('hostNotesEmail', () => {
  const email = hostNotesEmail({ hostFirstName: 'Greg', players, token: TOKEN, unsubscribeUrl: 'https://x.test/u?t=1' })
  it('greets the host and gives every player a row', () => {
    expect(email.text).toMatch(/^Dear Greg,/)
    for (const p of players) expect(email.text).toContain(`\n${p.name}:\n`)
    expect(email.html).toContain('Sam &lt;Guest&gt;:')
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

describe('parseSorted', () => {
  const body = '> Dana Smith:\nShe’s opening a second\n> office in Reno.\nTom loves sailing. Bob was funny. Dana wants to meet a CPA.'
  const parse = (o: unknown) => parseSorted(JSON.stringify(o), players, body)
  it('keeps the host’s words, one note per person', () => {
    expect(parse({
      notes: [
        { player: 2, text: 'loves sailing.' },
        { player: 1, text: "She's opening a second office in Reno." },
        { player: 1, text: 'Dana wants to meet a CPA.' },
      ],
      unsorted: ['Bob was funny.'],
      not_there: [3, 3, 9],
    })).toEqual({
      notes: [
        { index: 0, text: "She's opening a second office in Reno.\nDana wants to meet a CPA." },
        { index: 1, text: 'loves sailing.' },
      ],
      unsorted: ['Bob was funny.'],
      notThere: [2],
    })
  })
  it('never files words the host didn’t write, or a person not on the list', () => {
    expect(parse({
      notes: [{ player: 1, text: 'Dana is expanding.' }, { player: 7, text: 'Bob was funny.' }],
      unsorted: [], not_there: [],
    })).toEqual({ notes: [], unsorted: ['Dana is expanding.', 'Bob was funny.'], notThere: [] })
  })
  it('is null when unreadable', () => {
    expect(parseSorted('nope', players, body)).toBeNull()
    expect(parse({ notes: [] })).toBeNull()
  })
})

describe('isOwnerEmail', () => {
  it('is Greg’s address only', () => {
    expect(isOwnerEmail(' Greg@LinkUp.golf ')).toBe(true)
    expect(isOwnerEmail('info@linkup.golf')).toBe(false)
    expect(isOwnerEmail(null)).toBe(false)
  })
})
