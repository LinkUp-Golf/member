// A device that has signed in with a code, remembered for 90 days so signing
// out and back in there needs no new one (Greg, 2026-11-30). For one member at
// one email, so a changed email starts again, and never for an admin. The
// cookie is a random key; only its hash is stored. Server-only.

import { createHash, randomBytes } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { logger } from '@/lib/logger'

export const DEVICE_COOKIE = 'linkup_device'
export const DEVICE_DAYS = 90

const hash = (token: string) => createHash('sha256').update(token).digest('hex')

interface DeviceMember {
  id: string
  is_admin: boolean | null
}

/** Any doubt reads as not trusted: the cost is one code. */
export async function isTrustedDevice(
  admin: SupabaseClient,
  token: string | undefined,
  member: DeviceMember,
  email: string,
): Promise<boolean> {
  if (!token || member.is_admin) return false
  const { data, error } = await admin
    .from('trusted_devices')
    .select('id')
    .eq('token_hash', hash(token))
    .eq('member_id', member.id)
    .eq('email', email)
    .gt('expires_at', new Date().toISOString())
    .maybeSingle()
  return !error && !!data
}

/** The key to keep in this device's cookie, or null when it isn't remembered. */
export async function rememberDevice(
  admin: SupabaseClient,
  member: DeviceMember,
  email: string,
): Promise<string | null> {
  if (member.is_admin) return null
  const token = randomBytes(32).toString('base64url')
  const { error } = await admin.from('trusted_devices').insert({
    member_id: member.id,
    email,
    token_hash: hash(token),
    expires_at: new Date(Date.now() + DEVICE_DAYS * 86_400_000).toISOString(),
  })
  if (error) {
    logger.warn('Device not remembered', { action: 'trusted_device', userId: member.id, errorMessage: error.message })
    return null
  }
  return token
}
