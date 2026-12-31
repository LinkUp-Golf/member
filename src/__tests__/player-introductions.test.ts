import { describe, expect, it } from 'vitest'
import {
  introOptOutPage, introReferenceIn, isPlayerIntroSubject, parseIntroReply, peopleToAskAbout, playerIntroEmail, playerReminderEmail, reminderDue,
} from '@/lib/player-introductions/rules'
import { isHostNotesSubject, referenceIn } from '@/lib/host-notes/rules'

const greg = { member_id: 'g', name: 'Gregory Lipper' }
const dana = { member_id: 'd', name: 'Dana Sample' }
const guest = { member_id: null, name: 'Sam Lee' }
const TOKEN = '0123456789abcdef'
const TZ = 'America/Los_Angeles'
const mail = (people = [greg, dana, guest]) => playerIntroEmail({ firstName: 'Tom', people, token: TOKEN, stopUrl: 'https://x/stop', unsubscribeUrl: 'https://x/u' })

describe('who a player is asked about', () => {
  it('is everyone else who played', () => expect(peopleToAskAbout('g', [greg, dana, guest], [])).toEqual([dana, guest]))
  it('is nobody they were asked about before, guests by name', () =>
    expect(peopleToAskAbout('g', [greg, dana, guest], [dana, { member_id: null, name: 'sam lee' }])).toEqual([]))
})

describe('the email', () => {
  it('names the people and asks only for introductions', () => {
    const { text, html } = mail()
    expect(text).toContain('You met Gregory Lipper, Dana Sample and Sam Lee on the course today.')
    expect(text).toContain("It's entirely up to you.")
    expect(text).not.toMatch(/learn|notes about|tell us about/i)
    expect(html).toContain('<strong>Dana Sample</strong>')
    expect(introReferenceIn(text)).toBe(TOKEN)
    expect(referenceIn(text)).toBeNull()
  })
  it('doesn’t claim they met everyone on a day with several foursomes', () => {
    expect(mail([greg, dana, guest, { member_id: 'x', name: 'Ann Fox' }]).text).toContain('Here is who else played today:')
  })
  it('has subjects of its own', () => {
    expect(isPlayerIntroSubject('Re: Members helping members')).toBe(true)
    expect(isPlayerIntroSubject('RE: The introductions you thought of last week')).toBe(true)
    expect(isHostNotesSubject('Re: Members helping members')).toBe(false)
  })
  it('escapes what a member wrote in the reminder, and says it is the last', () => {
    const r = playerReminderEmail({ firstName: '', introductions: [{ person: 'Dana', text: '<b>Judy</b>' }, { person: '', text: 'Frank' }], token: TOKEN, stopUrl: 'https://x/stop', unsubscribeUrl: 'u' })
    expect(r.html).toContain('For Dana: &lt;b&gt;Judy')
    expect(r.text).toContain('- Frank')
    expect(r.text).toContain('the last reminder')
  })
})

describe('opting out', () => {
  it('is a link of its own, apart from unsubscribing from everything', () => {
    const { html, text } = mail()
    expect(html).toContain('<a href="https://x/stop"')
    expect(html).toContain('Stop these introduction emails')
    expect(text).toContain('Unsubscribe from all LinkUp email: https://x/u')
  })
  it('says what stopped, and offers it back', () => {
    expect(introOptOutPage('stopped', TOKEN)).toContain(`/api/email/introductions?t=${TOKEN}&amp;undo=1`)
    expect(introOptOutPage('failed', '"><script>')).not.toContain('<script>')
  })
})

describe('the reminder', () => {
  const at = '2027-01-05T04:00:00Z' // 8 PM on the 4th
  it('waits a week, and for the morning', () => {
    expect(reminderDue(at, TZ, new Date('2027-01-11T20:00:00Z'))).toBe(false)
    expect(reminderDue(at, TZ, new Date('2027-01-12T04:30:00Z'))).toBe(false)
    expect(reminderDue(at, TZ, new Date('2027-01-12T17:00:00Z'))).toBe(true)
  })
})

describe('reading a reply', () => {
  const body = 'Dana should meet Judy. Greg talks a lot.'
  const answer = (introductions: unknown, message_for_team = false) => JSON.stringify({ introductions, message_for_team })
  it('keeps the member’s own words', () =>
    expect(parseIntroReply(answer([{ player: 2, text: 'Dana should meet Judy.' }]), [greg, dana], body)).toEqual({
      introductions: [{ person: 'Dana Sample', text: 'Dana should meet Judy.' }], messageForTeam: false,
    }))
  it('leaves the person blank when it wasn’t clear', () =>
    expect(parseIntroReply(answer([{ player: 0, text: 'meet Judy' }]), [greg, dana], body)?.introductions[0]?.person).toBe(''))
  it('refuses words that aren’t in the reply', () => {
    expect(parseIntroReply(answer([{ player: 1, text: 'Invented' }]), [greg], body)).toBeNull()
    expect(parseIntroReply('nope', [greg], body)).toBeNull()
  })
  it('accepts a reply with none', () => expect(parseIntroReply(answer([], true), [greg], body)).toEqual({ introductions: [], messageForTeam: true }))
})
