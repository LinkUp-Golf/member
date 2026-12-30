// Where a member whose membership has lapsed goes after proving their email
// (Greg, 2026-12-29). They are never signed in: a failed payment leads to the
// Update card page and nothing else. Server-only.

import { billingStateOf } from './card'
import { cardLinkToken, UPDATE_CARD_PATH } from './link'
import { logger } from '@/lib/logger'

export const MEMBERSHIP_REQUIRED_PATH = '/membership-required'

/** Only for someone who has just proved this is their address: it tells how their payment stands. */
export async function lapsedMemberPath(memberId: string): Promise<string> {
  const contactUs = `${MEMBERSHIP_REQUIRED_PATH}?reason=contact`
  try {
    const { state, subscriptionId } = await billingStateOf(memberId)
    if (state === 'failing' && subscriptionId) {
      const token = cardLinkToken(subscriptionId)
      if (token) return `${UPDATE_CARD_PATH}?t=${encodeURIComponent(token)}`
    }
    if (state === 'ended') return `${MEMBERSHIP_REQUIRED_PATH}?reason=ended`
    // Paying, yet GHL has no tag for them: somebody has to look.
    if (state === 'active') logger.error('A paying member is locked out', { action: 'billing.paying_locked_out', userId: memberId })
  } catch (err) {
    logger.error('Lapsed member’s payment could not be read', { action: 'billing.lapsed_failed', userId: memberId, errorMessage: String(err) })
  }
  return contactUs
}
