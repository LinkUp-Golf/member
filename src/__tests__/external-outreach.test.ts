import { describe, it, expect } from 'vitest'
import {
  COMPANY_SIZES_BY,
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
  it('keeps only listed choices, once each', () => {
    const icp = parseIcp({
      industries: ['Real Estate', 'Real Estate', 'Made up'],
      roles: ['Finance', 'Pilot'],
      experience: ['10–20 years', 7],
      size_metric: 'employees',
      company_sizes: ['11–50 employees', 'Under $1M revenue'],
    })
    expect(icp.industries).toEqual(['Real Estate'])
    expect(icp.roles).toEqual(['Finance'])
    expect(icp.experience).toEqual(['10–20 years'])
    expect(icp.company_sizes).toEqual(['11–50 employees'])
  })

  it('reads company size against the metric chosen', () => {
    const icp = parseIcp({ size_metric: 'revenue', company_sizes: [COMPANY_SIZES_BY.revenue[1], COMPANY_SIZES_BY.employees[0]] })
    expect(icp.size_metric).toBe('revenue')
    expect(icp.company_sizes).toEqual([COMPANY_SIZES_BY.revenue[1]])
  })

  it('trims the Other answers and caps them', () => {
    const icp = parseIcp({ industry_other: '  Wine   imports ', role_other: 'x'.repeat(200) })
    expect(icp.industry_other).toBe('Wine imports')
    expect(icp.role_other.length).toBe(60)
  })

  it('survives a body that is not an object', () => {
    expect(icpIsEmpty(parseIcp(null))).toBe(true)
  })
})

describe('icpIsEmpty', () => {
  it('a message alone is not an ICP', () => {
    expect(icpIsEmpty(parseIcp({ message: 'Hello' }))).toBe(true)
  })
  it('any one criterion is enough ("and/or")', () => {
    expect(icpIsEmpty(parseIcp({ experience: ['20+ years'] }))).toBe(false)
    expect(icpIsEmpty(parseIcp({ role_other: 'Fleet manager' }))).toBe(false)
  })
})

describe('describeIcp', () => {
  it('names what was chosen, Other included', () => {
    expect(describeIcp(parseIcp({ industries: ['Insurance'], industry_other: 'Marine', roles: ['Sales'] })))
      .toBe('Industry: Insurance, Marine · Role: Sales')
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
  it('writes one row per request, readable labels, safe cells', () => {
    const csv = requestsCsv([{
      ...parseIcp({ industries: ['Insurance'], size_metric: 'revenue', company_sizes: ['$1M–$10M revenue'], roles: ['Sales', 'Finance'] }),
      message: '=HYPERLINK("x")',
      created_at: '2026-12-12T18:00:00Z',
      member_name: 'Dana Smith',
      member_email: 'dana@example.com',
      action: 'start',
    }])
    const [header, row] = csv.trim().split('\r\n')
    expect(header?.startsWith('Sent,Member,Email,Button,Industry')).toBe(true)
    expect(row).toContain('Start')
    expect(row).toContain('Revenue')
    expect(row).toContain('Sales; Finance')
    expect(row).toContain(`"'=HYPERLINK(""x"")"`)
  })
})
