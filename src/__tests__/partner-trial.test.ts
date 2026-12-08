import { describe, it, expect } from 'vitest'
import {
  addDays,
  codeIsOpen,
  codeValidUntil,
  lastTrialDay,
  normalisePhone,
  parseSignup,
  partnerConfig,
  safeCell,
  trialAllowsDate,
  trialExpiresOn,
  trialReportCsv,
  trialStep,
} from '@/lib/partners/trial'
import {
  courseTagsHeld,
  hasAnyAccessTag,
  hasMembershipTag,
  hasTrialTag,
  isGuestOnly,
  partnerTrialOf,
} from '@/lib/ghl/tags'
import { listedInDirectory, trialLabel } from '@/lib/members/directory'

const TRIAL = 'trial-babesgolf'

describe('the trial tag', () => {
  it('gives full access, as a member has, not a guest’s', () => {
    expect(hasAnyAccessTag([TRIAL])).toBe(true)
    expect(isGuestOnly([TRIAL])).toBe(false)
    expect(courseTagsHeld([TRIAL])).toEqual([TRIAL])
  })

  it('is not a membership: no workflow, no referral commission', () => {
    expect(hasMembershipTag([TRIAL])).toBe(false)
  })

  it('names its partner, whatever the case', () => {
    expect(partnerTrialOf(['Trial-BabesGolf'])).toBe('babesgolf')
    expect(hasTrialTag(['member-active-SD'])).toBe(false)
  })

  it('leaves a guest once it comes off', () => {
    expect(isGuestOnly(['source-babesgolf'])).toBe(true)
    expect(hasAnyAccessTag(['source-babesgolf'])).toBe(false)
  })
})

describe('the directory', () => {
  const jane = { first_name: 'Jane', last_name: 'Doe', ghl_tags: [TRIAL] }

  it('lists someone on a trial, with the partner’s label', () => {
    expect(listedInDirectory(jane, 'member-active-SD')).toBe(true)
    expect(trialLabel(jane)).toBe('BabesGolf')
  })

  it('drops the label once she has joined', () => {
    expect(trialLabel({ ghl_tags: [TRIAL, 'member-active-SD'] })).toBeNull()
    expect(trialLabel({ ghl_tags: ['member-active-SD'] })).toBeNull()
  })

  it('still leaves out a nameless one', () => {
    expect(listedInDirectory({ ...jane, first_name: '', last_name: '' }, 'member-active-SD')).toBe(false)
  })
})

describe('dates', () => {
  it('runs 30 days: the last day is day 30, the day after it has no access', () => {
    expect(trialExpiresOn('2027-01-14')).toBe('2027-02-13')
    expect(lastTrialDay('2027-02-13')).toBe('2027-02-12')
  })

  it('crosses a DST change without losing a day', () => {
    expect(addDays('2027-03-10', 30)).toBe('2027-04-09')
  })

  it('opens a code for 30 days from its start, both ends included', () => {
    const code = { issued_on: '2027-01-01', valid_until: codeValidUntil('2027-01-01') }
    expect(code.valid_until).toBe('2027-01-31')
    expect(codeIsOpen(code, '2026-12-31')).toBe(false)
    expect(codeIsOpen(code, '2027-01-01')).toBe(true)
    expect(codeIsOpen(code, '2027-01-31')).toBe(true)
    expect(codeIsOpen(code, '2027-02-01')).toBe(false)
  })

  it('lets her join events only before the trial ends', () => {
    expect(trialAllowsDate('2027-02-13', '2027-02-12')).toBe(true)
    expect(trialAllowsDate('2027-02-13', '2027-02-13')).toBe(false)
    expect(trialAllowsDate('2027-02-13', '2027-03-01')).toBe(false)
  })
})

describe('trialStep: what the daily cron does', () => {
  const active = { status: 'active', expires_on: '2027-02-13', reminder_sent_at: null }

  it('does nothing early in the month', () => {
    expect(trialStep(active, '2027-02-07', false)).toBeNull()
  })

  it('reminds from 5 days before, once', () => {
    expect(trialStep(active, '2027-02-08', false)).toBe('remind')
    expect(trialStep({ ...active, reminder_sent_at: '2027-02-08T16:00:00Z' }, '2027-02-09', false)).toBeNull()
  })

  it('ends on the day, reminded or not', () => {
    expect(trialStep(active, '2027-02-13', false)).toBe('end')
    expect(trialStep({ ...active, reminder_sent_at: 'x' }, '2027-02-20', false)).toBe('end')
  })

  it('marks a member converted, whenever she joined', () => {
    expect(trialStep(active, '2027-01-20', true)).toBe('converted')
    expect(trialStep(active, '2027-02-13', true)).toBe('converted')
  })

  it('leaves a finished trial alone', () => {
    expect(trialStep({ ...active, status: 'ended' }, '2027-02-20', false)).toBeNull()
    expect(trialStep({ ...active, status: 'converted' }, '2027-02-20', true)).toBeNull()
  })
})

describe('the sign-up form', () => {
  const good = { first_name: ' Jane ', last_name: 'Doe', email: 'jane@example.com', phone: '(619) 555-0100', code: 'BabesGolf-Jan-27' }

  it('accepts a full form, trimmed', () => {
    const r = parseSignup(good)
    expect(r.ok && r.value.first_name).toBe('Jane')
  })

  it('refuses what’s missing or malformed', () => {
    expect(parseSignup({ ...good, last_name: '' }).ok).toBe(false)
    expect(parseSignup({ ...good, email: 'jane' }).ok).toBe(false)
    expect(parseSignup({ ...good, phone: '555-0100' }).ok).toBe(false)
    expect(parseSignup({ ...good, code: '' }).ok).toBe(false)
    expect(parseSignup(null).ok).toBe(false)
  })

  it('matches a phone however it was typed', () => {
    expect(normalisePhone('+1 (619) 555-0100')).toBe('6195550100')
    expect(normalisePhone('619.555.0100')).toBe('6195550100')
  })

  it('knows BabesGolf and nobody else', () => {
    expect(partnerConfig('BabesGolf')?.trialTag).toBe(TRIAL)
    expect(partnerConfig('other')).toBeNull()
  })
})

describe('the CSV', () => {
  it('has Greg’s columns and one row per sign-up', () => {
    const csv = trialReportCsv([{
      first_name: 'Jane', last_name: 'Doe', email: 'jane@example.com', phone: '+1 619 555 0100',
      started_on: '2027-01-14', code: 'BabesGolf-Jan-27', events: ['Jan 20 Aviara', 'Feb 3 Aviara'],
    }])
    const [header, row] = csv.split('\r\n')
    expect(header).toBe('First name,Last name,Email,Phone,Signed up,Code,Events joined')
    expect(row).toBe("Jane,Doe,jane@example.com,'+1 619 555 0100,2027-01-14,BabesGolf-Jan-27,Jan 20 Aviara; Feb 3 Aviara")
  })

  it('never lets a cell run as a formula', () => {
    expect(safeCell('=HYPERLINK("x")')).toBe(`'=HYPERLINK("x")`)
    expect(safeCell('Jane')).toBe('Jane')
  })
})
