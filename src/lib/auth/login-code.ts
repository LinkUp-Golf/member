// The emailed sign-in code: what one is, and storing and spending it.
// Server-only. The code is tied to the browser that asked for it by a
// challenge cookie, so a stranger can't burn somebody else's tries, and the
// address signed in is the one stored with the code, never one in a request.

import { createHmac, randomInt } from 'crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

export const CODE_MINUTES = 10
export const MAX_ATTEMPTS = 5
/** Codes one address may be sent. Also caps how often it can be guessed at. */
export const MAX_CODES_15_MIN = 5
export const MAX_CODES_DAY = 20

export const CHALLENGE_COOKIE = 'linkup_login_challenge'

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export const generateCode = (): string => String(randomInt(0, 1_000_000)).padStart(6, '0')

/** The digits of what was typed ("123 456" counts), or null if it isn't a code. */
export function parseCode(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const digits = value.replace(/[\s-]/g, '')
  return /^\d{6}$/.test(digits) ? digits : null
}

/** Keyed: six digits hashed plainly could be read back out of the table. */
export function hashCode(challengeId: string, code: string): string {
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!key) throw new Error('SUPABASE_SERVICE_ROLE_KEY is not set')
  return createHmac('sha256', key).update(`login-code:${challengeId}:${code}`).digest('hex')
}

/** Stores a new code. Null when the address has had its share. Throws on a database error. */
export async function issueCode(admin: SupabaseClient, challengeId: string, email: string): Promise<string | null> {
  const code = generateCode()
  const { data, error } = await admin.rpc('issue_login_code', {
    p_id: challengeId,
    p_email: email,
    p_code_hash: hashCode(challengeId, code),
    p_ttl_seconds: CODE_MINUTES * 60,
    p_max_15_min: MAX_CODES_15_MIN,
    p_max_day: MAX_CODES_DAY,
  })
  if (error) throw new Error(error.message)
  return data === true ? code : null
}

/** The address this code proves, or null: wrong, expired, used, or out of tries. */
export async function redeemCode(
  admin: SupabaseClient,
  challengeId: string | undefined,
  code: string,
): Promise<string | null> {
  if (!challengeId || !UUID.test(challengeId)) return null
  const { data, error } = await admin.rpc('use_login_code', {
    p_id: challengeId,
    p_code_hash: hashCode(challengeId, code),
    p_max_attempts: MAX_ATTEMPTS,
  })
  if (error) throw new Error(error.message)
  return typeof data === 'string' && data ? data : null
}
