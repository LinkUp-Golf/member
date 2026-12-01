import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SupabaseClient } from '@supabase/supabase-js'

vi.mock('@/lib/sync/index', () => ({ syncMember: vi.fn() }))

import { syncMember } from '@/lib/sync/index'
import { moveSignInEmail } from '@/lib/sync/sign-in-email'
import { adoptChangedEmail } from '@/lib/sync/email-change'
import type { GHLContact } from '@/types'

const NEW = 'ken@new.example'

interface Row { id: string; email: string; ghl_contact_id: string }

/** Supabase as these two use it: the members table, and users by address. */
function fake(rows: Row[], users: Record<string, string>) {
  const deleted: string[] = []
  const from = () => {
    const filters: ((r: Row) => boolean)[] = []
    const q = {
      select: () => q,
      eq: (k: keyof Row, v: string) => { filters.push(r => r[k] === v); return q },
      neq: (k: keyof Row, v: string) => { filters.push(r => r[k] !== v); return q },
      maybeSingle: async () => ({ data: rows.find(r => filters.every(f => f(r))) ?? null, error: null }),
    }
    return q
  }
  const admin = {
    updateUserById: async (id: string, { email }: { email: string }) => {
      const holder = Object.entries(users).find(([, e]) => e === email)?.[0]
      if (holder && holder !== id) return { error: { code: 'email_exists', message: 'already been registered' } }
      users[id] = email
      return { error: null }
    },
    generateLink: async ({ email }: { email: string }) => ({
      data: { user: { id: Object.entries(users).find(([, e]) => e === email)?.[0] } },
    }),
    deleteUser: async (id: string) => { deleted.push(id); delete users[id]; return { error: null } },
  }
  return { client: { from, auth: { admin } } as unknown as SupabaseClient, users, deleted }
}

const ken = (): Row => ({ id: 'ken', email: 'ken@old.example', ghl_contact_id: 'c1' })

describe('moveSignInEmail', () => {
  it('moves the sign-in to a free address', async () => {
    const f = fake([ken()], { ken: 'ken@old.example' })
    expect(await moveSignInEmail(f.client, 'ken', NEW)).toBe(true)
    expect(f.users.ken).toBe(NEW)
  })

  it('removes an empty account holding the address, then moves', async () => {
    const f = fake([ken()], { ken: 'ken@old.example', empty: NEW })
    expect(await moveSignInEmail(f.client, 'ken', NEW)).toBe(true)
    expect(f.deleted).toEqual(['empty'])
    expect(f.users.ken).toBe(NEW)
  })

  it('never touches another member’s account', async () => {
    const byRow = fake([ken(), { id: 'dana', email: NEW, ghl_contact_id: 'c2' }], { ken: 'ken@old.example', dana: NEW })
    expect(await moveSignInEmail(byRow.client, 'ken', NEW)).toBe(false)

    // Same, where the other member's row still shows a different address.
    const bySignIn = fake([ken(), { id: 'dana', email: 'dana@x.example', ghl_contact_id: 'c2' }], { ken: 'ken@old.example', dana: NEW })
    expect(await moveSignInEmail(bySignIn.client, 'ken', NEW)).toBe(false)

    expect([...byRow.deleted, ...bySignIn.deleted]).toEqual([])
    expect(bySignIn.users.ken).toBe('ken@old.example')
  })
})

describe('adoptChangedEmail', () => {
  beforeEach(() => vi.mocked(syncMember).mockReset())
  const contact = (email: string) => ({ id: 'c1', email }) as GHLContact

  it('leaves someone the app has never seen to sign up as usual', async () => {
    expect(await adoptChangedEmail(fake([], {}).client, contact(NEW), NEW)).toBe('new')
    expect(syncMember).not.toHaveBeenCalled()
  })

  it('syncs a member whose address changed in GHL', async () => {
    const row = ken()
    vi.mocked(syncMember).mockImplementation(async () => {
      row.email = NEW
      return { success: true, action: 'updated' }
    })
    expect(await adoptChangedEmail(fake([row], {}).client, contact(NEW), NEW)).toBe('moved')
  })

  it('refuses when the address could not be moved, or is not the contact’s main one', async () => {
    expect(await adoptChangedEmail(fake([ken()], {}).client, contact(NEW), NEW)).toBe('failed')
    expect(await adoptChangedEmail(fake([ken()], {}).client, contact('ken@old.example'), NEW)).toBe('failed')
  })
})
