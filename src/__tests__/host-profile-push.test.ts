import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('@/lib/ghl/client', () => ({
  addContactTagsStrict: vi.fn(), removeContactTagsStrict: vi.fn(),
  getContactCustomFieldDefs: vi.fn(), ghlFetch: vi.fn(),
}))

import { getContactCustomFieldDefs, ghlFetch } from '@/lib/ghl/client'
import { GhlProfileSyncError, pushProfileToGhl } from '@/lib/sync/profile.push'

const defs = (...keys: string[]) => keys.map(k => ({ id: `id:${k}`, name: k, fieldKey: k }))
const CLUB_KEYS = ['contact.host_club', 'contact.host_club_website', 'contact.host_club_town']
const club = { club_name: 'The Farms', club_website: '', club_town: 'Rancho Santa Fe' }
const sent = () => JSON.parse(vi.mocked(ghlFetch).mock.calls[0]?.[1]?.body as string)

beforeEach(() => { vi.mocked(ghlFetch).mockReset().mockResolvedValue({}); vi.mocked(getContactCustomFieldDefs).mockReset() })

describe('pushProfileToGhl for a host', () => {
  it('writes name, title and club in one request, blanks included', async () => {
    vi.mocked(getContactCustomFieldDefs).mockResolvedValue(defs('contact.title', ...CLUB_KEYS))
    expect(await pushProfileToGhl('c1', { first_name: 'Ana', role_title: 'CEO' }, club)).toBe(true)
    expect(ghlFetch).toHaveBeenCalledTimes(1)
    expect(sent()).toEqual({
      firstName: 'Ana',
      customFields: [
        { id: 'id:contact.title', field_value: 'CEO' },
        { id: 'id:contact.host_club', field_value: 'The Farms' },
        { id: 'id:contact.host_club_website', field_value: '' },
        { id: 'id:contact.host_club_town', field_value: 'Rancho Santa Fe' },
      ],
    })
  })
  it('without the club fields in GHL, writes the rest and says the club wasn’t', async () => {
    vi.mocked(getContactCustomFieldDefs).mockResolvedValue(defs('contact.title'))
    expect(await pushProfileToGhl('c1', { last_name: 'Diaz' }, club)).toBe(false)
    expect(sent()).toEqual({ lastName: 'Diaz' })
    vi.mocked(ghlFetch).mockClear()
    expect(await pushProfileToGhl('c1', {}, club)).toBe(false)
    expect(ghlFetch).not.toHaveBeenCalled()
  })
  it('never sends a blank name, and throws when GHL can’t be reached', async () => {
    vi.mocked(getContactCustomFieldDefs).mockResolvedValue([])
    await pushProfileToGhl('c1', { first_name: ' ', business_name: 'Acme' })
    expect(sent()).toEqual({ companyName: 'Acme' })
    vi.mocked(ghlFetch).mockRejectedValue(new Error('down'))
    await expect(pushProfileToGhl('c1', { business_name: 'B' })).rejects.toBeInstanceOf(GhlProfileSyncError)
  })
})
