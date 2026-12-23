// The "Update card" link in a failed-payment email. It has to work without
// signing in: a failed payment can take the membership tag off in GHL, and with
// it the member's way into the app.
//
// The token names one subscription and is signed. All its holder can do is add
// a card to that subscription, on Stripe's page.

import { createHmac, timingSafeEqual } from 'crypto'

/** Public, in middleware's PUBLIC_ROUTES. */
export const UPDATE_CARD_PATH = '/update-card'
export const LINK_DAYS = 30

const key = () => process.env.EMAIL_UNSUBSCRIBE_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || ''
// Prefixed, so no other token signed with the same key can stand in for one.
const sign = (body: string) => createHmac('sha256', key()).update(`update-card:${body}`).digest('base64url')

/** '' when there's nothing to sign with. */
export function cardLinkToken(subscriptionId: string, now = new Date()): string {
  if (!key()) return ''
  const body = `${subscriptionId}.${Math.floor(now.getTime() / 1000) + LINK_DAYS * 86_400}`
  return `${body}.${sign(body)}`
}

/** The subscription a token names, or null if it's altered or out of date. */
export function readCardLink(token: unknown, now = new Date()): string | null {
  if (typeof token !== 'string' || !key()) return null
  const [id, expires, signature, extra] = token.split('.')
  if (!id || !expires || !signature || extra !== undefined || !/^sub_\w+$/.test(id)) return null
  const given = Buffer.from(signature)
  const wanted = Buffer.from(sign(`${id}.${expires}`))
  if (given.length !== wanted.length || !timingSafeEqual(given, wanted)) return null
  return Number(expires) * 1000 > now.getTime() ? id : null
}
