import { describe, it, expect } from 'vitest'
import {
  ANSWER_MAX,
  describeIcp,
  icpIsEmpty,
  latestPeriod,
  outreachStage,
  parseIcp,
  renewalEmailDue,
  requestsCsv,
  type PeriodLike,
} from '@/lib/outreach/rules'

const NOW = new Date('2026-12-12T18:00:00Z')

function period(daysAgo: number, extra: Partial<PeriodLike> = {}): PeriodLike {
  return {
    status: 'invoiced',
    started_at: new Date(NOW.getTime() - daysAgo * 86400000).toISOString(),
    renewal_email_sent_at: null,
    ...extra,
  }
}

describe('parseIcp', () => {
  it('keeps typed answers as written, tidied', () => {
    const icp = parseIcp({
      industry: '  Commercial   real estate ',
      role: 'CFO, Controller',
      size_headcount: '50-500',
      size_revenue: '$10M+',
    })
    expect(icp).toMatchObject({
      industry: 'Commercial real estate',
      role: 'CFO, Controller',
      size_headcount: '50-500',
      size_revenue: '$10M+',
    })
  })

  it('caps a typed answer', () => {
    expect(parseIcp({ industry: 'x'.repeat(500) }).industry.length).toBe(ANSWER_MAX)
  })

  it('keeps experience to the list, once each', () => {
    expect(parseIcp({ experience: ['10–20 years', '10–20 years', 'forever', 7] }).experience).toEqual(['10–20 years'])
  })

  it('ignores answers that are not text', () => {
    expect(parseIcp({ industry: ['Insurance'], role: 5 })).toMatchObject({ industry: '', role: '' })
  })

  it('survives a body that is not an object', () => {
    expect(icpIsEmpty(parseIcp(null))).toBe(true)
  })
})

describe('icpIsEmpty', () => {
  it('a message alone is not an ICP', () => {
    expect(icpIsEmpty(parseIcp({ message: 'Hello' }))).toBe(true)
  })
  it('blank spaces are not an answer', () => {
    expect(icpIsEmpty(parseIcp({ industry: '   ' }))).toBe(true)
  })
  it('any one answer is enough ("and/or")', () => {
    expect(icpIsEmpty(parseIcp({ experience: ['20+ years'] }))).toBe(false)
    expect(icpIsEmpty(parseIcp({ size_revenue: '$5M' }))).toBe(false)
  })
})

describe('describeIcp', () => {
  it('names each answer given', () => {
    expect(describeIcp(parseIcp({ industry: 'Insurance', role: 'Sales', size_headcount: '10-50' })))
      .toBe('Industry: Insurance · Role: Sales · Headcount: 10-50')
  })
})

describe('stages', () => {
  it('nothing started is none', () => {
    expect(outreachStage(null, NOW)).toBe('none')
  })
  it('inside 30 days is active, from day 30 renewal', () => {
    expect(outreachStage(period(29), NOW)).toBe('active')
    expect(outreachStage(period(30), NOW)).toBe('renewal')
  })
  it('an ended or voided period is none', () => {
    expect(outreachStage(period(40, { status: 'ended' }), NOW)).toBe('none')
    expect(outreachStage(period(3, { status: 'void' }), NOW)).toBe('none')
  })
  it('paid or not, the 30 days count from Start', () => {
    expect(outreachStage(period(31, { status: 'paid' }), NOW)).toBe('renewal')
  })
})

describe('renewal email', () => {
  it('goes once, after 30 days', () => {
    expect(renewalEmailDue(period(29), NOW)).toBe(false)
    expect(renewalEmailDue(period(30), NOW)).toBe(true)
    expect(renewalEmailDue(period(35, { renewal_email_sent_at: NOW.toISOString() }), NOW)).toBe(false)
  })
  it('never for an ended service', () => {
    expect(renewalEmailDue(period(35, { status: 'ended' }), NOW)).toBe(false)
  })
  it('the latest period decides: a renewal resets the clock', () => {
    const latest = latestPeriod([period(31), period(1)])
    expect(latest && renewalEmailDue(latest, NOW)).toBe(false)
  })
})

describe('requestsCsv', () => {
  const row = (extra: Record<string, unknown>) => ({
    ...parseIcp({ industry: 'Insurance', role: 'Sales, Finance', size_revenue: '$1M–$10M', ...extra }),
    created_at: '2026-12-12T18:00:00Z',
    member_name: 'Dana Smith',
    member_email: 'dana@example.com',
    action: 'start' as const,
  })

  it('writes one row per request, the typed answers as written, safe cells', () => {
    const csv = requestsCsv([row({ message: '=HYPERLINK("x")' })])
    const [header, line] = csv.trim().split('\r\n')
    expect(header).toBe('Sent,Member,Email,Button,Industry,Role,Company size (headcount),Company size (revenue),Years of experience,Outreach message')
    expect(line).toContain('Start,Insurance,"Sales, Finance",,$1M–$10M')
    expect(line).toContain(`"'=HYPERLINK(""x"")"`)
  })

  it('says when the default message is the one going out', () => {
    expect(requestsCsv([row({})])).toContain('Default message')
  })
})
