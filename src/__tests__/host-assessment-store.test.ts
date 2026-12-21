import { beforeEach, describe, expect, it, vi } from 'vitest'

const ghl = vi.hoisted(() => ({
  getContactByIdStrict: vi.fn(),
  addContactTagsStrict: vi.fn(),
  removeContactTagsStrict: vi.fn(),
}))
const syncMember = vi.hoisted(() => vi.fn())
const sendEmailToMember = vi.hoisted(() => vi.fn())
vi.mock('@/lib/supabase-server', () => ({ createAdminClient: vi.fn() }))
vi.mock('@/lib/ghl/client', () => ghl)
vi.mock('@/lib/sync', () => ({ syncMember }))
vi.mock('@/lib/sync/contact-repair', () => ({ repairContactId: vi.fn(async () => null) }))
vi.mock('@/lib/auth/ghl-validator', () => ({ invalidateMembershipCache: vi.fn(async () => {}) }))
vi.mock('@/lib/email/send', () => ({ sendEmailToMember }))
vi.mock('@/lib/notify', () => ({ kept: (p: Promise<unknown>) => p }))

import { continueHost, revokeHost } from '@/lib/hosts/assessment-store'

// Just enough of Supabase: rows in memory, equality filters, one write at a time.
type Row = Record<string, unknown>
let tables: Record<string, Row[]>
function from(table: string) {
  const filters: ((r: Row) => boolean)[] = []
  let write: { kind: 'insert' | 'update' | 'delete'; row?: Row } | null = null
  let single = false
  const run = () => {
    const rows = (tables[table] ??= [])
    if (write?.kind === 'insert') {
      const row = { id: `${table}-${rows.length + 1}`, ...write.row }
      rows.push(row)
      return { data: single ? row : [row], error: null }
    }
    const hit = rows.filter(r => filters.every(f => f(r)))
    if (write?.kind === 'update') hit.forEach(r => Object.assign(r, write!.row))
    if (write?.kind === 'delete') tables[table] = rows.filter(r => !hit.includes(r))
    return { data: single ? hit[0] ?? null : hit, error: null }
  }
  const q = {
    select: () => q,
    eq: (k: string, v: unknown) => { filters.push(r => r[k] === v); return q },
    maybeSingle: () => { single = true; return q },
    single: () => { single = true; return q },
    insert: (row: Row) => { write = { kind: 'insert', row }; return q },
    update: (row: Row) => { write = { kind: 'update', row }; return q },
    delete: () => { write = { kind: 'delete' }; return q },
    then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, no),
  }
  return q
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const admin = { from } as any
const NOW = new Date('2026-12-20T18:00:00Z')

beforeEach(() => {
  vi.resetAllMocks()
  vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app.linkup.golf')
  tables = {
    hosts: [{ id: 'h1', member_id: 'm1', status: 'active', assessment_notified_at: 'x', member: { first_name: 'John', is_admin: false, ghl_contact_id: 'c1' } }],
    host_assessments: [],
  }
  ghl.getContactByIdStrict.mockResolvedValue({ id: 'c1', tags: ['host-san diego', 'nbd client'] })
  syncMember.mockResolvedValue({ success: true })
  sendEmailToMember.mockResolvedValue({ sent: 1, failed: 0, skipped: false })
})

describe('continueHost', () => {
  it('keeps them a host and asks again in 30 days', async () => {
    expect(await continueHost(admin, 'h1', 'greg', NOW)).toEqual({ ok: true, review_on: '2027-01-19' })
    expect(tables.hosts![0]).toMatchObject({ status: 'active', assessment_notified_at: null })
    expect(sendEmailToMember).not.toHaveBeenCalled()
  })
})

describe('revokeHost', () => {
  it('swaps the host tag for the grace tag, records it, syncs and emails once', async () => {
    expect(await revokeHost(admin, 'h1', 'greg', NOW)).toEqual({ ok: true })
    expect(ghl.addContactTagsStrict).toHaveBeenCalledWith('c1', ['host-grace-san diego'])
    expect(ghl.removeContactTagsStrict).toHaveBeenCalledWith('c1', ['host-san diego'])
    expect(ghl.addContactTagsStrict.mock.invocationCallOrder[0]!).toBeLessThan(ghl.removeContactTagsStrict.mock.invocationCallOrder[0]!)
    expect(tables.hosts![0]!.status).toBe('suspended')
    expect(tables.host_assessments![0]).toMatchObject({ decision: 'revoke', had_membership: false, grace_ends_on: '2027-01-03' })
    expect(syncMember.mock.calls[0]![0].contact.tags).toEqual(['nbd client', 'host-grace-san diego'])
    expect(await revokeHost(admin, 'h1', 'greg', NOW)).toMatchObject({ ok: false, status: 409 })
    expect(sendEmailToMember).toHaveBeenCalledTimes(1)
    expect(sendEmailToMember.mock.calls[0]![1].body).toContain('January 2')
  })

  it('puts everything back and emails nobody when GHL refuses', async () => {
    ghl.removeContactTagsStrict.mockRejectedValueOnce(new Error('GHL down')).mockResolvedValue(undefined)
    expect(await revokeHost(admin, 'h1', 'greg', NOW)).toMatchObject({ ok: false, status: 502 })
    expect(tables.hosts![0]!.status).toBe('active')
    expect(tables.host_assessments).toEqual([])
    expect(ghl.removeContactTagsStrict).toHaveBeenLastCalledWith('c1', ['host-grace-san diego'])
    expect(sendEmailToMember).not.toHaveBeenCalled()
  })

  it('still emails when only the app’s own sync fails: GHL has ended it', async () => {
    syncMember.mockRejectedValue(new Error('blip'))
    expect(await revokeHost(admin, 'h1', 'greg', NOW)).toEqual({ ok: true })
    expect(sendEmailToMember).toHaveBeenCalledTimes(1)
  })

  it('refuses outside the live app, which shares its GHL', async () => {
    vi.stubEnv('NEXT_PUBLIC_APP_URL', 'https://app-dev.linkup.golf')
    expect(await revokeHost(admin, 'h1', 'greg', NOW)).toMatchObject({ ok: false, status: 409 })
    expect(ghl.removeContactTagsStrict).not.toHaveBeenCalled()
    expect(tables.hosts![0]!.status).toBe('active')
  })

  it('never ends an admin, or a host GHL can’t be asked about', async () => {
    ;(tables.hosts![0]!.member as Row).is_admin = true
    expect(await revokeHost(admin, 'h1', 'greg', NOW)).toMatchObject({ ok: false, status: 400 })
    ;(tables.hosts![0]!.member as Row).is_admin = false
    ghl.getContactByIdStrict.mockRejectedValue(new Error('timeout'))
    expect(await revokeHost(admin, 'h1', 'greg', NOW)).toMatchObject({ ok: false, status: 502 })
    expect(tables.hosts![0]!.status).toBe('active')
  })
})
