// Emails about being a host are paused (Greg, 2026-12-31): several people with
// the host tag haven't committed to hosting, and he is confirming or removing
// tags by January 7, 2027. Covers the hourly new-member notice and the evening
// email after a round. Mail about an event somebody is hosting still goes.
//
// Set HOST_EMAILS_HELD to false only once he says the list is done. Members who
// joined meanwhile then reach the hosts in one notice; rounds played meanwhile
// are not asked about afterwards.

import { isOwnerEmail } from '@/lib/auth/owner'

export const HOST_EMAILS_HELD = true

/** The owner still gets his own evening email, which is how its replies get tried. */
export function hostEmailHeld(email: string | null | undefined, held: boolean = HOST_EMAILS_HELD): boolean {
  return held && !isOwnerEmail(email)
}
