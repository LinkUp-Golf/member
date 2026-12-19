import { describe, it, expect, beforeEach } from 'vitest'
import { allowedByHost, loadViewerRestrictions, restrictedByHost, saveExclusions, setRestricted } from '@/lib/hosts/restrictions-store'
import { visibleEvents } from '@/lib/hosts/restrictions'

// Just enough of Supabase for the store: rows in memory, the filters it uses.
type Row = Record<string, unknown>
let tables: Record<string, Row[]>
let broken: Set<string>

function from(table: string) {
  const filters: ((r: Row) => boolean)[] = []
  let action: 'read' | 'delete' = 'read'
  let single = false
  const run = () => {
    if (broken.has(table)) return { data: null, error: { message: `${table} is missing` } }
    const rows = (tables[table] ??= [])
    const hit = rows.filter(r => filters.every(f => f(r)))
    if (action === 'delete') tables[table] = rows.filter(r => !hit.includes(r))
    return { data: single ? hit[0] ?? null : hit, error: null }
  }
  const q = {
    select: () => q,
    eq: (k: string, v: unknown) => { filters.push(r => r[k] === v); return q },
    neq: (k: string, v: unknown) => { filters.push(r => r[k] !== v); return q },
    maybeSingle: () => { single = true; return q },
    delete: () => { action = 'delete'; return q },
    upsert: async (row: Row, o: { onConflict: string }) => {
      const keys = o.onConflict.split(',')
      tables[table] = [...(tables[table] ?? []).filter(r => keys.some(k => r[k] !== row[k])), row]
      return { error: null }
    },
    then: (ok: (v: unknown) => unknown, no?: (e: unknown) => unknown) => Promise.resolve().then(run).then(ok, no),
  }
  return q
}
// eslint-disable-next-line @typescript-eslint/no-explicit-any
const admin = { from } as any

const events = [{ id: 'john-1', host_member_id: 'john' }, { id: 'john-2', host_member_id: 'john' }, { id: 'ken-1', host_member_id: 'ken' }]
const sees = async (id: string, isAdmin = false) => visibleEvents(events, await loadViewerRestrictions(admin, id, isAdmin)).map(e => e.id)

beforeEach(async () => {
  broken = new Set()
  tables = {
    member_profiles: [
      { id: 'john', role_title: 'Wealth Manager', business_name: 'Simon Wealth', industry_category: 'Financial Services' },
      { id: 'wanda', role_title: 'Private Wealth Advisor', business_name: 'Acme', industry_category: null },
      { id: 'lee', role_title: 'Attorney', business_name: 'Lee Law', industry_category: 'Professional Services (Legal)' },
    ],
  }
  await saveExclusions(admin, 'john', { industries: [], words: ['wealth'] })
})

describe('what an excluded member sees', () => {
  it('hides only that host’s events, and only from those who match', async () => {
    expect(await sees('wanda')).toEqual(['ken-1'])
    expect(await sees('lee')).toEqual(['john-1', 'john-2', 'ken-1'])
  })
  it('keeps the host’s own events, and an admin’s view, whole', async () => {
    expect(await sees('john')).toHaveLength(3)
    expect(await sees('wanda', true)).toHaveLength(3)
  })
  it('keeps an event they’re already on', async () => {
    tables.event_registrations = [{ event_id: 'john-2', member_id: 'wanda', status: 'joined' }]
    expect(await sees('wanda')).toEqual(['john-2', 'ken-1'])
  })
  it('follows a changed job title, and an emptied list', async () => {
    tables.member_profiles!.find(p => p.id === 'lee')!.role_title = 'Wealth Planner'
    expect(await sees('lee')).toEqual(['ken-1'])
    await saveExclusions(admin, 'john', { industries: [], words: [] })
    expect(await sees('lee')).toHaveLength(3)
  })
  it('still applies restrictions by name when the exclusions can’t be read', async () => {
    await setRestricted(admin, 'ken', 'wanda', true)
    broken.add('host_exclusions')
    expect(await sees('wanda')).toEqual(['john-1', 'john-2'])
  })
})

describe('the host’s choice about one person', () => {
  it('lets in someone who matches, then keeps them out again', async () => {
    expect(await setRestricted(admin, 'john', 'wanda', false)).toBe('allowed')
    expect(await sees('wanda')).toHaveLength(3)
    expect(await setRestricted(admin, 'john', 'wanda', true)).toBe('restricted')
    expect(await sees('wanda')).toEqual(['ken-1'])
    expect((await allowedByHost(admin, 'john')).size).toBe(0)
  })
  it('lifting a restriction on someone who doesn’t match leaves no exception behind', async () => {
    await setRestricted(admin, 'john', 'lee', true)
    expect(await sees('lee')).toEqual(['ken-1'])
    expect(await setRestricted(admin, 'john', 'lee', false)).toBeNull()
    expect((await allowedByHost(admin, 'john')).size).toBe(0)
    expect((await restrictedByHost(admin, 'john')).size).toBe(0)
    expect(await sees('lee')).toHaveLength(3)
  })
})
