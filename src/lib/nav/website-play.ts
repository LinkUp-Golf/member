// Where a click on the booking calendar picture at linkup.golf/play goes
// (Greg, 2027-01-01): a member into the app, anyone else to the sign-up page.
//
// The website can't see who is signed in to the app, so its picture links to
// app.linkup.golf/play and the app decides. A member who has signed out isn't
// signed in but has usually used a sign-in code on this device before
// (the linkup_device cookie, 90 days), so they get the sign-in page, not the
// sales page. A member on a new device looks like anyone else; the website's
// own "Member sign-in" link is for them. Pure, tested in website-play.test.ts.

import { MEMBERSHIP_JOIN_URL } from '@/lib/constants'

export interface PlayVisitor {
  signedIn: boolean
  /** This browser holds the cookie a used sign-in code leaves. */
  knownDevice: boolean
}

/** A path in the app, or the website's absolute sign-up address. */
export function websitePlayTarget({ signedIn, knownDevice }: PlayVisitor): string {
  // A guest who is signed in is sent on to /become-a-member by the middleware.
  if (signedIn) return '/calendar'
  if (knownDevice) return '/login'
  return MEMBERSHIP_JOIN_URL
}
