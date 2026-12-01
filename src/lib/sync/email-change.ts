// Before someone signs in with an address the app doesn't know: is it a member
// whose email was changed in GHL? If so, sync them now, which moves their
// sign-in to the new address (./sign-in-email), rather than letting Supabase
// make them a second, empty account. Server-only.

import type { SupabaseClient } from '@supabase/supabase-js'
import { syncMember } from './index'
import type { GHLContact } from '@/types'

/**
 * 'new'    — nobody in the app is this contact; sign-up goes on as usual.
 * 'moved'  — the member now signs in with this address.
 * 'failed' — they're a member under another address that couldn't be moved.
 *            Don't sign them in: it would make an empty account.
 */
export async function adoptChangedEmail(
  admin: SupabaseClient,
  contact: GHLContact,
  email: string,
  requestId?: string,
): Promise<'new' | 'moved' | 'failed'> {
  const { data: member, error } = await admin
    .from('members')
    .select('id')
    .eq('ghl_contact_id', contact.id)
    .maybeSingle()
  if (error) return 'failed'
  if (!member) return 'new'

  // GHL can match a contact on an additional address; only its main one is
  // the sign-in address.
  if ((contact.email ?? '').trim().toLowerCase() !== email) return 'failed'

  await syncMember({ contact, userId: member.id, ctx: { supabase: admin, requestId } })

  const { data: after } = await admin.from('members').select('email').eq('id', member.id).maybeSingle()
  return after?.email === email ? 'moved' : 'failed'
}
