// A club a host asks for that isn't on LinkUp yet: its name and, if they have
// it, its website. Asked on the Host's events screen (Add a club) and on Become
// a Host, through the same fields and rules.
//
// It used to carry dates, tee times, guests and a rate, which became old-style
// hosted rounds. Hosts post calendar events instead, once the club is set up
// (Greg, 2026-11-30).

import { HOST_DEFAULT_PAYMENT_OPTIONS } from '@/lib/bookings/payment-options'

export const NEW_LINKUP_NAME_MIN = 2
export const NEW_LINKUP_NAME_MAX = 120
export const NEW_LINKUP_WEBSITE_MAX = 200

export interface NewClubValues {
  name: string
  /** Optional. */
  website: string
}

export type NewClubErrors = Partial<Record<keyof NewClubValues, string>>

export const emptyNewClub = (): NewClubValues => ({ name: '', website: '' })

/** Anything filled in? On the application an untouched one is skipped. */
export const newClubStarted = (v: NewClubValues): boolean => v.name.trim() !== '' || v.website.trim() !== ''

/** Field-by-field errors; an empty object means it's good to send. */
export function validateNewClub(v: NewClubValues): NewClubErrors {
  const errors: NewClubErrors = {}
  const name = v.name.trim()
  if (name.length < NEW_LINKUP_NAME_MIN) errors.name = 'Enter the club name'
  else if (name.length > NEW_LINKUP_NAME_MAX) errors.name = `At most ${NEW_LINKUP_NAME_MAX} characters`

  const website = v.website.trim()
  if (website && !/^https?:\/\/.+/i.test(website)) errors.website = 'Website must start with https://'
  else if (website.length > NEW_LINKUP_WEBSITE_MAX) errors.website = `At most ${NEW_LINKUP_WEBSITE_MAX} characters`
  return errors
}

/** The body of POST /api/courses/request. A host's club is paid at the club. */
export const clubRequest = (v: NewClubValues) => ({
  name: v.name.trim(),
  website: v.website.trim() || null,
  payment_options: [...HOST_DEFAULT_PAYMENT_OPTIONS],
})
