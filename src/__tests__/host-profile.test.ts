import { describe, it, expect } from 'vitest'
import {
  hostClub, linkedinAddress, parseHostProfile, searchHosts, sortHosts, webAddress, HOST_MESSAGE_MAX_LENGTH,
  type HostIntroduction, type HostProfileForm,
} from '@/lib/hosts/profile'

const form = (over: Partial<HostProfileForm> = {}): HostProfileForm => ({
  first_name: 'Ana', last_name: 'Diaz', role_title: 'CEO', business_name: 'Acme', linkedin_url: '',
  club_name: 'The Oaks', club_website: '', club_town: 'Vista', message: '', ...over,
})

describe('web addresses', () => {
  it('adds https and refuses what isn’t a site', () => {
    expect(webAddress('www.club.com')).toBe('https://www.club.com/')
    expect(webAddress(' http://club.com/golf ')).toBe('http://club.com/golf')
    for (const bad of ['', null, 'club', 'our club .com', 'javascript:alert(1)', 'mailto:a@b.com', 'https://user:pw@club.com']) {
      expect(webAddress(bad)).toBeNull()
    }
  })
  it('takes only linkedin.com for LinkedIn', () => {
    expect(linkedinAddress('linkedin.com/in/ana')).toBe('https://linkedin.com/in/ana')
    for (const bad of ['LinkedIn', 'https://notlinkedin.com/in/ana', 'https://linkedin.com.evil.com']) expect(linkedinAddress(bad)).toBeNull()
  })
})

describe('parseHostProfile', () => {
  it('tidies what was typed and keeps the message’s paragraphs', () => {
    const r = parseHostProfile(form({ first_name: '  Ana  Maria ', club_website: 'club.com', message: ' Hi\r\n\r\n\r\n\r\nThere ' }), form())
    expect(r).toEqual({ ok: true, value: form({ first_name: 'Ana Maria', club_website: 'https://club.com/', message: 'Hi\n\nThere' }) })
  })
  it('needs both names and every field', () => {
    expect(parseHostProfile(form({ last_name: ' ' }), form())).toMatchObject({ ok: false, error: 'Type your last name' })
    expect(parseHostProfile({ first_name: 'Ana' }, form()).ok).toBe(false)
    expect(parseHostProfile(null, form()).ok).toBe(false)
  })
  it('refuses a bad address, but not one already on file and unchanged', () => {
    expect(parseHostProfile(form({ linkedin_url: 'LinkedIn' }), form()).ok).toBe(false)
    expect(parseHostProfile(form({ linkedin_url: 'LinkedIn', message: 'Hi' }), form({ linkedin_url: 'LinkedIn' })).ok).toBe(true)
    expect(parseHostProfile(form({ club_website: 'our club' }), form()).ok).toBe(false)
  })
  it('caps the message', () => {
    expect(parseHostProfile(form({ message: 'x'.repeat(HOST_MESSAGE_MAX_LENGTH) }), form()).ok).toBe(true)
    expect(parseHostProfile(form({ message: 'x'.repeat(HOST_MESSAGE_MAX_LENGTH + 1) }), form()).ok).toBe(false)
  })
})

describe('hostClub', () => {
  const venues = [
    { id: '2', name: 'Shadow', city: 'Vista', lead_host_member_id: 'me' },
    { id: '1', name: 'Aviara', city: 'Carlsbad', lead_host_member_id: null },
  ]
  it('starts from the venue they lead, else the first by name', () => {
    expect(hostClub(null, venues, 'me')).toEqual({ club_name: 'Shadow', club_website: '', club_town: 'Vista' })
    expect(hostClub(null, venues, 'you')).toMatchObject({ club_name: 'Aviara', club_town: 'Carlsbad' })
    expect(hostClub(null, [], 'me')).toEqual({ club_name: '', club_website: '', club_town: '' })
  })
  it('never fills a named club from a venue', () => {
    expect(hostClub({ club_name: 'The Farms', club_website: null, club_town: null }, venues, 'me')).toEqual({ club_name: 'The Farms', club_website: '', club_town: '' })
  })
})

const host = (over: Partial<HostIntroduction>): HostIntroduction => ({
  id: over.name ?? 'x', name: 'X', avatar_url: null, title: '', company: '', industry: '', club: '', town: '', club_website: null, linkedin: null, message: '', ...over,
})
const hosts = [
  host({ name: 'Bo', club: 'St. Mark’s Golf Club', town: 'San Marcos', avatar_url: 'b.jpg' }),
  host({ name: 'Al', club: 'The Farms', town: 'Rancho Santa Fe' }),
  host({ name: 'Cy' }),
]
const names = (list: HostIntroduction[]) => list.map(h => h.name).join()

describe('the member page', () => {
  it('searches club and town together', () => {
    expect(names(searchHosts(hosts, { club: '', town: '' }))).toBe('Bo,Al,Cy')
    expect(names(searchHosts(hosts, { club: 'st marks', town: '' }))).toBe('Bo')
    expect(names(searchHosts(hosts, { club: 'golf club farms', town: '' }))).toBe('')
    expect(names(searchHosts(hosts, { club: 'farms', town: 'RANCHO' }))).toBe('Al')
    expect(names(searchHosts(hosts, { club: 'farms', town: 'vista' }))).toBe('')
  })
  it('sorts with blanks last either way', () => {
    expect(names(sortHosts(hosts, 'town', true))).toBe('Al,Bo,Cy')
    expect(names(sortHosts(hosts, 'town', false))).toBe('Bo,Al,Cy')
    expect(names(sortHosts(hosts, 'name', false))).toBe('Cy,Bo,Al')
    expect(names(sortHosts(hosts, 'avatar_url', true))).toBe('Bo,Al,Cy')
    expect(names(sortHosts(hosts, 'avatar_url', false))).toBe('Al,Cy,Bo')
  })
})
