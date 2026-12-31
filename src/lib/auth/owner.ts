// The owner: Greg, by his sign-in address. A few things are his alone, not
// every admin's (what hosts wrote about members, 2026-12-31). Pure, so the
// client can hide a menu item with it; the server check is withOwnerAuth.

export const OWNER_EMAIL = 'greg@linkup.golf'

export function isOwnerEmail(email: string | null | undefined): boolean {
  return (email ?? '').trim().toLowerCase() === OWNER_EMAIL
}
