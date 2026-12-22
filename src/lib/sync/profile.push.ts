// App → GHL half of the two-way profile sync (rules: src/lib/ghl/profile-fields.ts).
//
// A member's edit is written to GHL *first*, and these functions throw on any
// failure so the caller can refuse the save. Saving locally anyway would look
// fine for a day, until the nightly GHL → app sync put GHL's old value back
// over the member's change.

import {
  addContactTagsStrict,
  getContactCustomFieldDefs,
  ghlFetch,
  removeContactTagsStrict,
} from '@/lib/ghl/client'
import { logger } from '@/lib/logger'
import { HOST_CLUB_FIELD_KEYS, HOST_CLUB_FIELDS, type HostClub } from '@/lib/hosts/profile'
import {
  contactUpdateBody,
  genderTagChanges,
  type ProfileChanges,
  type StoredGender,
} from '@/lib/ghl/profile-fields'

export class GhlProfileSyncError extends Error {}

/**
 * Writes profile fields to the GHL contact, and a host's club with them where
 * given, in one request so it's all or nothing. No-op when there's nothing to
 * write.
 *
 * Returns whether the club was written. Where GHL doesn't have its three
 * fields yet it isn't, and the save goes ahead: a field GHL lacks can't
 * overwrite the app at the next sync.
 */
export async function pushProfileToGhl(contactId: string, changes: ProfileChanges, club?: HostClub): Promise<boolean> {
  if (Object.keys(changes).length === 0 && !club) return false

  const defs = await getContactCustomFieldDefs()
  const idByKey = new Map(defs.map(d => [d.fieldKey, d.id]))
  const { body, missing } = contactUpdateBody(changes, idByKey)
  if (missing.length) {
    logger.error('GHL custom fields not found for profile sync', {
      action: 'ghl_profile_push',
      metadata: { missing, contactId },
    })
    throw new GhlProfileSyncError(`GoHighLevel has no field ${missing.join(', ')}`)
  }

  const clubFields = club ? HOST_CLUB_FIELDS.map(f => ({ id: idByKey.get(HOST_CLUB_FIELD_KEYS[f]), field_value: club[f] })) : []
  const clubWritten = clubFields.length > 0 && clubFields.every(f => f.id)
  if (clubWritten) {
    body.customFields = [...(body.customFields ?? []), ...(clubFields as { id: string; field_value: string }[])]
  } else if (club) {
    logger.error('GHL is missing the fields for a host club; saved in the app only', {
      action: 'ghl_profile_push',
      metadata: { fields: Object.values(HOST_CLUB_FIELD_KEYS), contactId },
    })
  }
  if (Object.keys(body).length === 0) return false

  try {
    await ghlFetch(`/contacts/${contactId}`, { method: 'PUT', body: JSON.stringify(body) })
    return clubWritten
  } catch (err) {
    logger.warn('GHL profile push failed', { action: 'ghl_profile_push', errorMessage: String(err), metadata: { contactId } })
    throw new GhlProfileSyncError('Could not reach GoHighLevel')
  }
}

/** Leaves exactly one gender tag on the contact (none for null). */
export async function pushGenderToGhl(contactId: string, gender: StoredGender | null): Promise<void> {
  const { add, remove } = genderTagChanges(gender)
  try {
    await removeContactTagsStrict(contactId, remove)
    await addContactTagsStrict(contactId, add)
  } catch (err) {
    logger.warn('GHL gender tag push failed', { action: 'ghl_gender_push', errorMessage: String(err), metadata: { contactId } })
    throw new GhlProfileSyncError('Could not reach GoHighLevel')
  }
}
