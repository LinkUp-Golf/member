// ============================================================
// LinkUp Golf — GoHighLevel API Client
// Uses the official @gohighlevel/api-client SDK for contacts,
// tags, and workflows. Raw fetch retained only for calendar
// free-slot queries which are not yet in the SDK.
// Server-side only — never import in client components.
// ============================================================

import { randomBytes } from 'crypto'
import { HighLevel } from '@gohighlevel/api-client'
import { formatInTimeZone } from 'date-fns-tz'
import type { GHLContact, GHLCalendarEvent, GHLBookingSlot } from '@/types'
import { GHLError, ErrorCode } from '@/lib/errors/app-error'
import { logger } from '@/lib/logger'
import { GHL_CONTACT_FIELDS, GHL_BASE_URL, GHL_API_VERSION, GHL_OPPORTUNITY_SOURCE, GHL_DEFAULT_ASSIGNEE_ID, GHL_CALENDAR_PROVIDER_ID, GHL_CALENDAR_RULES, GHL_CALENDAR_APPOINTMENTS_PER_SLOT, GHL_CALENDAR_EVENT_TITLE, GHL_CALENDAR_LOCATION, GHL_CALENDAR_FORM_ID, GHL_CALENDAR_REDIRECT_URL, GHL_CALENDAR_THANKS_MESSAGE, GHL_BOOKING_REMINDER_WEBHOOK_PATH, GHL_PAYMENT_REMINDER_WEBHOOK_PATH, GHL_HOSTED_EVENT_TAKEDOWN_WEBHOOK_PATH } from '@/lib/constants'
import { getCache, withCache } from '@/lib/cache'
import { GHL_CAL_RULES_NS, GHL_CAL_RULES_TTL_MS, ghlCalendarRulesKey } from '@/lib/cache/keys'
import { remindersToSwitchOff, type GHLCalendarNotification } from './calendar-notifications'

const GHL_LOCATION_ID = process.env.GHL_LOCATION_ID ?? ''
// Agency-level. Only the user endpoints need it — creating a sub-account user
// is an agency action, not a location one — so it's read separately and every
// caller degrades when it's unset rather than failing.
const GHL_COMPANY_ID = process.env.GHL_COMPANY_ID ?? ''

// ---- SDK client (singleton) ---------------------------------
// Initialized lazily so the process startup doesn't fail if the
// env var is missing during tests or build time.
let _client: HighLevel | null = null

function getClient(): HighLevel {
  if (!_client) {
    if (!process.env.GHL_API_KEY) throw new GHLError('GHL_API_KEY is not set', ErrorCode.GHL_UNAVAILABLE)
    _client = new HighLevel({ privateIntegrationToken: process.env.GHL_API_KEY })
  }
  return _client
}

// ---- Raw fetch for endpoints not covered by the SDK ---------
// Exported so sibling modules covering other uncovered areas (./coupons) share
// one place that knows the base URL, the auth header and the error mapping.
// `Version` is spread last from options.headers, so a caller on a different API
// version (the payments endpoints are on v3) can override it.
export async function ghlFetch<T>(path: string, options: RequestInit = {}): Promise<T> {
  const res = await fetch(`${GHL_BASE_URL}${path}`, {
    ...options,
    headers: {
      Authorization: `Bearer ${process.env.GHL_API_KEY}`,
      'Content-Type': 'application/json',
      Version: GHL_API_VERSION,
      ...options.headers,
    },
  })

  if (!res.ok) {
    const body = await res.text().catch(() => '')
    const code = res.status === 404 ? ErrorCode.GHL_CONTACT_NOT_FOUND : ErrorCode.GHL_UNAVAILABLE
    logger.error(`GHL ${res.status} ${path}: ${body.slice(0, 200)}`, { action: 'ghl_fetch_error', statusCode: res.status })
    let parsedBody: unknown
    try { parsedBody = JSON.parse(body) } catch { /* not JSON */ }
    throw new GHLError(`GHL API error ${res.status}`, code, { path, statusCode: res.status, body: parsedBody })
  }

  // Some endpoints (e.g. DELETE) return 204 / an empty body — parsing that as
  // JSON would throw and be mistaken for a request failure.
  if (res.status === 204) return undefined as T
  const text = await res.text()
  if (!text) return undefined as T
  return JSON.parse(text) as T
}

// ---- Contacts -----------------------------------------------

export async function getContactByEmail(email: string): Promise<GHLContact | null> {
  try {
    const res = await getClient().contacts.getDuplicateContact({ locationId: GHL_LOCATION_ID, email })
    const contact = (res as { contact?: GHLContact })?.contact
    return contact ?? null
  } catch (err) {
    logger.warn('getContactByEmail failed', { action: 'ghl_contact_lookup', errorMessage: String(err) })
    return null
  }
}

export async function getContactById(contactId: string): Promise<GHLContact | null> {
  try {
    const res = await getClient().contacts.getContact({ contactId })
    const contact = (res as { contact?: GHLContact })?.contact
    return contact ?? null
  } catch (err) {
    logger.warn('getContactById failed', { action: 'ghl_contact_lookup', errorMessage: String(err) })
    return null
  }
}

// Like getContactById, but rethrows as a GHLError instead of collapsing every
// failure to null — used only by validateGHLMembership, which must tell "GHL
// is genuinely down" (fail secure to cache) apart from "contact was actually
// deleted" (fail closed, wipe cache). A raw fetch/network error here would
// otherwise be indistinguishable from a real 404 and treated as a revoked
// membership on every transient GHL outage.
/** The HTTP status on an error from the GHL SDK (top-level `statusCode`) or axios (`response.status`). */
export function ghlErrorStatus(err: unknown): number | undefined {
  const e = err as { statusCode?: unknown; response?: { status?: unknown; statusCode?: unknown } } | null
  const status = e?.statusCode ?? e?.response?.status ?? e?.response?.statusCode
  return typeof status === 'number' ? status : undefined
}

/**
 * Whether GHL said the contact doesn't exist. It answers a deleted or merged
 * contact with 400 "Contact not found for id:…", not 404 — so checking for
 * 404 alone read every missing contact as GHL being down.
 */
export function isContactNotFoundError(err: unknown): boolean {
  const status = ghlErrorStatus(err)
  if (status === 404) return true
  if (status !== 400) return false
  const e = err as { message?: unknown; response?: { message?: unknown; error?: unknown } } | null
  const text = [e?.message, e?.response?.message, e?.response?.error].filter(v => typeof v === 'string').join(' ')
  return /not found/i.test(text)
}

export async function getContactByIdStrict(contactId: string): Promise<GHLContact | null> {
  try {
    const res = await getClient().contacts.getContact({ contactId })
    const contact = (res as { contact?: GHLContact })?.contact
    return contact ?? null
  } catch (err) {
    if (isContactNotFoundError(err)) return null
    const status = ghlErrorStatus(err)
    logger.warn('getContactByIdStrict failed', { action: 'ghl_contact_lookup', errorMessage: String(err) })
    throw new GHLError('GHL contact lookup failed', ErrorCode.GHL_UNAVAILABLE, { contactId, statusCode: status })
  }
}

export async function createContact(params: {
  firstName: string
  lastName: string
  /** Optional: an admin can add a player by name alone (see @/lib/bookings/admin-players). */
  email?: string | null
  phone?: string | null
}): Promise<string> {
  try {
    const data = await ghlFetch<{ contact: { id: string } }>('/contacts', {
      method: 'POST',
      body: JSON.stringify({
        locationId: GHL_LOCATION_ID,
        firstName: params.firstName,
        lastName: params.lastName,
        ...(params.email ? { email: params.email } : {}),
        ...(params.phone ? { phone: params.phone } : {}),
      }),
    })
    const id = data.contact?.id
    if (!id) throw new GHLError('GHL did not return a contact id', ErrorCode.GHL_UNAVAILABLE)
    return id
  } catch (err) {
    // Don't silently reuse whatever contact GHL matched on failure (e.g. a
    // "duplicated contacts" rejection by phone/email) — that contact could
    // belong to a different person entirely (like the booker), so misattaching
    // the guest's appointment to it would be worse than failing loudly here.
    const ghlMessage = err instanceof GHLError
      ? (err.context?.body as { message?: string } | undefined)?.message
      : undefined
    logger.warn('createContact failed', { action: 'ghl_contact_create', errorMessage: String(err) })
    throw new GHLError(ghlMessage ?? 'Failed to create GHL contact', ErrorCode.GHL_UNAVAILABLE)
  }
}

export async function updateContact(
  contactId: string,
  fields: Partial<{ firstName: string; lastName: string; phone: string; tags: string[] }>
): Promise<boolean> {
  try {
    await getClient().contacts.updateContact({ contactId }, fields)
    return true
  } catch (err) {
    logger.warn('updateContact failed', { action: 'ghl_contact_update', errorMessage: String(err) })
    return false
  }
}

// Resolve a contact by email, creating one if it doesn't exist. Used to land
// referred non-members in GHL as leads. Best-effort: returns null (rather than
// throwing) if GHL is unavailable — referral attribution itself lives in our DB,
// so a GHL outage must not block linking.
export async function findOrCreateContactByEmail(params: {
  email: string
  firstName?: string | null
  lastName?: string | null
}): Promise<string | null> {
  try {
    const existing = (await getContactByEmail(params.email))?.id ?? null
    if (existing) return existing
    return await createContact({
      // GHL requires a name; fall back to the email local-part for non-members
      // linked by email only.
      firstName: params.firstName?.trim() || params.email.split('@')[0] || 'Referral',
      lastName: params.lastName?.trim() || '',
      email: params.email,
    })
  } catch (err) {
    logger.warn('findOrCreateContactByEmail failed', { action: 'ghl_contact_find_or_create', errorMessage: String(err) })
    return null
  }
}

export function contactHasTag(contact: GHLContact, tag: string): boolean {
  return contact.tags?.includes(tag) ?? false
}

export async function addTagToContact(contactId: string, tag: string): Promise<boolean> {
  try {
    await getClient().contacts.addTags({ contactId }, { tags: [tag] })
    return true
  } catch (err) {
    logger.warn('addTagToContact failed', { action: 'ghl_tag_add', errorMessage: String(err) })
    return false
  }
}

// Like addTagToContact / removeTagFromContact, but several tags at once and
// throwing on failure — for the profile sync, which must refuse a member's save
// rather than let GHL and the app disagree.
export async function addContactTagsStrict(contactId: string, tags: string[]): Promise<void> {
  if (tags.length) await getClient().contacts.addTags({ contactId }, { tags })
}

export async function removeContactTagsStrict(contactId: string, tags: string[]): Promise<void> {
  if (tags.length) await getClient().contacts.removeTags({ contactId }, { tags })
}

export async function removeTagFromContact(contactId: string, tag: string): Promise<boolean> {
  try {
    await getClient().contacts.removeTags({ contactId }, { tags: [tag] })
    return true
  } catch (err) {
    logger.warn('removeTagFromContact failed', { action: 'ghl_tag_remove', errorMessage: String(err) })
    return false
  }
}

// ---- Custom fields ------------------------------------------

export interface GHLCustomFieldDef {
  id: string
  name: string
  /** Stable object key, e.g. "contact.company_name". */
  fieldKey: string
}

// Contact custom-field definitions are memoised for the process lifetime (like
// getLocationTimezone) — they change only when an admin edits the field schema
// in GHL, and we need them to map a stable object key to the opaque id GHL
// stores each value under on a contact.
let _contactCustomFieldDefs: GHLCustomFieldDef[] | null = null

// GET /locations/:locationId/customFields?model=contact → the location's contact
// custom-field definitions (each carries its object key + id). The
// /custom-fields/object-key/:objectKey endpoint only supports custom objects,
// not the standard contact/opportunity models, so we use this one for contacts.
export async function getContactCustomFieldDefs(): Promise<GHLCustomFieldDef[]> {
  if (_contactCustomFieldDefs) return _contactCustomFieldDefs
  try {
    const data = await ghlFetch<{
      customFields?: Array<{ id: string; name?: string; fieldKey?: string; key?: string }>
    }>(`/locations/${GHL_LOCATION_ID}/customFields?model=contact`)
    const fields = (data.customFields ?? [])
      .map(f => ({ id: f.id, name: f.name ?? '', fieldKey: f.fieldKey ?? f.key ?? '' }))
      .filter(f => f.id && f.fieldKey)
    _contactCustomFieldDefs = fields
    return fields
  } catch (err) {
    logger.warn('getContactCustomFieldDefs failed', { action: 'ghl_custom_fields', errorMessage: String(err) })
    // An integration key without the custom-fields scope gets a 401 here. The
    // fields whose ids we know still sync, both ways.
    return [
      { id: GHL_CONTACT_FIELDS.TITLE, name: 'Title', fieldKey: 'contact.title' },
      { id: GHL_CONTACT_FIELDS.LINKEDIN, name: 'LinkedIn', fieldKey: 'contact.linkedin' },
      { id: GHL_CONTACT_FIELDS.NONPROFITS, name: 'Non-profits', fieldKey: 'contact.nonprofits' },
    ]
  }
}

// Reads named custom-field values off a contact, keyed by object key
// (e.g. "contact.company_name"). Returns only keys that resolved to a
// non-empty, trimmed string value.
export async function getContactCustomFieldValues(
  contact: GHLContact,
  objectKeys: string[]
): Promise<Record<string, string>> {
  // GHL returns the value under `value` (typed) but some responses use
  // `fieldValue`; read both defensively.
  const cfs = (contact.customFields ?? []) as Array<{ id: string; value?: unknown; fieldValue?: unknown }>
  if (cfs.length === 0) return {}

  const defs = await getContactCustomFieldDefs()
  const idByKey = new Map(defs.map(d => [d.fieldKey, d.id]))
  const rawById = new Map(cfs.map(f => [f.id, f.value ?? f.fieldValue]))

  const out: Record<string, string> = {}
  for (const key of objectKeys) {
    const id = idByKey.get(key)
    if (!id) continue
    const raw = rawById.get(id)
    const value = typeof raw === 'string' ? raw.trim() : ''
    if (value) out[key] = value
  }
  return out
}

// Reads one custom-field value straight off the contact by its field id.
//
// Unlike getContactCustomFieldValues this needs no network call — the id is
// what GHL already keys the value under on the contact, so there's no
// definitions lookup to map through. It's also immune to the field's object
// key being renamed in GHL, which is why it's worth having as a fallback for
// fields whose id we know.
export function getContactCustomFieldValueById(contact: GHLContact, fieldId: string): string {
  const cfs = (contact.customFields ?? []) as Array<{ id: string; value?: unknown; fieldValue?: unknown }>
  const match = cfs.find(f => f.id === fieldId)
  const raw = match?.value ?? match?.fieldValue
  return typeof raw === 'string' ? raw.trim() : ''
}

// ---- Conversations -------------------------------------------

// Sends an SMS immediately via the GHL Conversations API — no workflow or
// automation involved, unlike triggerWorkflow/triggerBookingReminderWebhook
// below. Used for admin-initiated, one-off nudges (e.g. "please pay now").
export async function sendSms(contactId: string, message: string): Promise<boolean> {
  try {
    await ghlFetch('/conversations/messages', {
      method: 'POST',
      body: JSON.stringify({ type: 'SMS', contactId, message }),
    })
    return true
  } catch (err) {
    logger.warn('sendSms failed', { action: 'ghl_sms_send', errorMessage: String(err) })
    return false
  }
}

// ---- Emails / Notifications (via GHL workflows) -------------

export async function triggerWorkflow(params: {
  workflowId: string
  contactId: string
  customData?: Record<string, string>
}): Promise<boolean> {
  try {
    await getClient().contacts.addContactToWorkflow(
      { contactId: params.contactId, workflowId: params.workflowId },
      { eventStartTime: new Date().toISOString(), ...params.customData }
    )
    return true
  } catch (err) {
    logger.warn('triggerWorkflow failed', { action: 'ghl_workflow_trigger', errorMessage: String(err) })
    return false
  }
}

// Fires the GHL inbound webhook used for booking reminders (7d/3d/6h before
// a tee time) — a plain POST to a workflow-trigger URL, not the REST API,
// so it doesn't go through ghlFetch/GHL_BASE_URL.
export async function triggerBookingReminderWebhook(payload: {
  type: '7 days' | '3 days' | '6 hours'
  email: string
  firstName: string
  content: string
}): Promise<boolean> {
  try {
    const res = await fetch(`${GHL_BASE_URL}${GHL_BOOKING_REMINDER_WEBHOOK_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!res.ok) {
      logger.warn('triggerBookingReminderWebhook failed', { action: 'ghl_reminder_webhook', metadata: { statusCode: res.status } })
      return false
    }
    return true
  } catch (err) {
    logger.warn('triggerBookingReminderWebhook failed', { action: 'ghl_reminder_webhook', errorMessage: String(err) })
    return false
  }
}

// Fires the GHL inbound webhook used for admin-initiated payment reminders on
// unpaid bookings (tentative / availability_confirmed). Same plain-POST
// pattern as triggerBookingReminderWebhook — the GHL workflow composes and
// sends the actual message; `email` lets it match the target contact.
export async function triggerPaymentReminderWebhook(payload: {
  firstName: string
  eventTime: string
  eventLocation: string
  paymentLink: string
  email?: string
}): Promise<boolean> {
  try {
    const res = await fetch(`${GHL_BASE_URL}${GHL_PAYMENT_REMINDER_WEBHOOK_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!res.ok) {
      logger.warn('triggerPaymentReminderWebhook failed', { action: 'ghl_payment_reminder_webhook', metadata: { statusCode: res.status } })
      return false
    }
    return true
  } catch (err) {
    logger.warn('triggerPaymentReminderWebhook failed', { action: 'ghl_payment_reminder_webhook', errorMessage: String(err) })
    return false
  }
}

// Fires the GHL inbound webhook that emails a host when an admin takes their
// live event down. Same plain-POST pattern as the two above — GHL composes and
// sends the message; `email` matches the target contact.
//
// The workflow doesn't exist yet, so the path constant is empty and this
// returns false without calling out. Deliberately not a warning: an email
// nobody has built isn't a failure, and a takedown is rare enough that one
// info line saying why no email went out is worth having.
export async function triggerHostedEventTakedownWebhook(payload: {
  firstName: string
  email: string
  courseName: string
  eventDate: string
  reason: string
  releasedCount: number
}): Promise<boolean> {
  if (!GHL_HOSTED_EVENT_TAKEDOWN_WEBHOOK_PATH) {
    logger.info('Hosted-event takedown email skipped — GHL webhook not configured', {
      action: 'ghl_hosted_event_takedown_webhook',
      metadata: { configured: false },
    })
    return false
  }

  try {
    const res = await fetch(`${GHL_BASE_URL}${GHL_HOSTED_EVENT_TAKEDOWN_WEBHOOK_PATH}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    })
    if (!res.ok) {
      logger.warn('triggerHostedEventTakedownWebhook failed', { action: 'ghl_hosted_event_takedown_webhook', metadata: { statusCode: res.status } })
      return false
    }
    return true
  } catch (err) {
    logger.warn('triggerHostedEventTakedownWebhook failed', { action: 'ghl_hosted_event_takedown_webhook', errorMessage: String(err) })
    return false
  }
}

// ---- Media library ------------------------------------------

// How long to wait for GHL before giving up on the mirror. The caller is
// holding a host's upload open, and a copy landing in a second system is not
// worth making them wait on an unresponsive one.
const MEDIA_UPLOAD_TIMEOUT_MS = 15_000

export interface GhlMediaUpload {
  /** GHL's fileId — its handle for the file in the media library. */
  fileId: string
  /** Public URL of the stored file. */
  url: string
}

/**
 * Upload a file to the location's GHL media library.
 *
 * Deliberately a bare fetch rather than the SDK's medias.uploadMediaContent:
 * the SDK's axios instance defaults every request to
 * `Content-Type: application/json`, and a multipart body needs the header left
 * unset so the runtime can generate the boundary. Path, method and response
 * shape are still the SDK's — see
 * node_modules/@gohighlevel/api-client/dist/lib/code/medias.
 *
 * Returns null rather than throwing on any failure. Every caller is mirroring
 * something already stored safely elsewhere, so a GHL problem should cost the
 * copy and nothing else.
 */
export async function uploadMediaToGhl(params: {
  bytes: ArrayBuffer
  fileName: string
  contentType: string
}): Promise<GhlMediaUpload | null> {
  if (!GHL_LOCATION_ID) {
    logger.warn('GHL media upload skipped — GHL_LOCATION_ID is not set', { action: 'ghl_media_upload' })
    return null
  }

  try {
    const form = new FormData()
    form.append('file', new Blob([params.bytes], { type: params.contentType }), params.fileName)
    form.append('name', params.fileName)
    // false = we're sending the bytes; true would mean "fetch it from fileUrl".
    form.append('hosted', 'false')
    // Which media library to put it in. The SDK builds no query string for this
    // call (unlike fetch/delete, where these two are query params), so they go
    // in the body.
    form.append('altType', 'location')
    form.append('altId', GHL_LOCATION_ID)

    const res = await fetch(`${GHL_BASE_URL}/medias/upload-file`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${process.env.GHL_API_KEY}`,
        Version: GHL_API_VERSION,
        // No Content-Type on purpose — fetch derives it, with the boundary,
        // from the FormData. Setting it by hand produces a body GHL can't parse.
      },
      body: form,
      signal: AbortSignal.timeout(MEDIA_UPLOAD_TIMEOUT_MS),
    })

    if (!res.ok) {
      const body = await res.text().catch(() => '')
      logger.warn('GHL media upload failed', {
        action: 'ghl_media_upload',
        metadata: { statusCode: res.status, body: body.slice(0, 200) },
      })
      return null
    }

    const json = await res.json().catch(() => null) as { fileId?: string; url?: string } | null
    if (!json?.fileId || !json.url) {
      logger.warn('GHL media upload returned an unexpected body', {
        action: 'ghl_media_upload',
        metadata: { keys: json ? Object.keys(json) : [] },
      })
      return null
    }

    return { fileId: json.fileId, url: json.url }
  } catch (err) {
    logger.warn('GHL media upload failed', { action: 'ghl_media_upload', errorMessage: String(err) })
    return null
  }
}

/**
 * Remove a file from the media library.
 *
 * Needed because proofs used to be mirrored to GHL the moment a host uploaded
 * them, so rows written before that changed carry a ghl_media_id for a photo
 * that can still be replaced or deleted here. Without this, removing such a
 * proof would leave the GHL copy behind with nothing pointing at it.
 *
 * altType/altId are query params on this call, not body fields — the opposite
 * of upload-file above. Returns false rather than throwing: the LinkUp side of
 * the deletion has already happened by the time this runs.
 */
export async function deleteGhlMedia(fileId: string): Promise<boolean> {
  if (!GHL_LOCATION_ID) {
    logger.warn('GHL media delete skipped — GHL_LOCATION_ID is not set', { action: 'ghl_media_delete' })
    return false
  }

  try {
    const res = await fetch(
      `${GHL_BASE_URL}/medias/${encodeURIComponent(fileId)}?altType=location&altId=${encodeURIComponent(GHL_LOCATION_ID)}`,
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${process.env.GHL_API_KEY}`,
          Version: GHL_API_VERSION,
        },
        signal: AbortSignal.timeout(MEDIA_UPLOAD_TIMEOUT_MS),
      }
    )

    // Already gone is the outcome we wanted.
    if (res.ok || res.status === 404) return true

    const body = await res.text().catch(() => '')
    logger.warn('GHL media delete failed', {
      action: 'ghl_media_delete',
      metadata: { statusCode: res.status, body: body.slice(0, 200), file_id: fileId },
    })
    return false
  } catch (err) {
    logger.warn('GHL media delete failed', { action: 'ghl_media_delete', errorMessage: String(err) })
    return false
  }
}

// ---- Calendar (raw fetch — not yet in SDK) ------------------

// Cached location timezone — fetched once per process lifetime.
// GHL: GET /locations/:locationId/timezones → { timezones: string[] }
// The first entry is the location's configured timezone.
let _locationTimezone: string | null = null

// fallback is used when GHL returns no timezone data; callers should pass the
// user's request timezone so we never silently fall through to a wrong offset.
export async function getLocationTimezone(fallback?: string): Promise<string> {
  if (_locationTimezone) return _locationTimezone
  try {
    const data = await ghlFetch<{ timezones: string[] }>(
      `/locations/${GHL_LOCATION_ID}/timezones`
    )
    const tz = Array.isArray(data.timezones) ? data.timezones[0] : null
    if (tz) {
      _locationTimezone = tz
      return tz
    }
  } catch (err) {
    logger.warn('getLocationTimezone failed', { action: 'ghl_location_timezone', errorMessage: String(err) })
  }
  return fallback ?? Intl.DateTimeFormat().resolvedOptions().timeZone
}

// GET /calendars/{id}/free-slots.
// Response shape: { "YYYY-MM-DD": { slots: { "ISO_DATETIME": spotsOpen } }, traceId: "..." }
// Returns a map of date string → slot array so the UI can show the full month at once.
//
// GHL caps the range at 31 days, which is why every caller works a month at a
// time and why "when is this venue next open" has to be a walk rather than one
// long query — there is no next-slot endpoint either. Widening startDate/endDate
// past a month doesn't get more back, it gets an error.
export async function getAvailableSlots(params: {
  calendarId: string
  startDate: string  // YYYY-MM-DD
  endDate: string    // YYYY-MM-DD
  timezone: string
  userId?: string
  sendSeatsPerSlot?: boolean
  // Used only if GHL can't tell us the calendar's slot duration.
  fallbackDurationMins: number
}): Promise<Record<string, GHLBookingSlot[]>> {
  try {
    const startMs = new Date(params.startDate).getTime()
    const endMs = new Date(params.endDate + 'T23:59:59').getTime()

    // A slot's end is start + the calendar's own meeting duration.
    const durationMins = await resolveMeetingDurationMins(params.calendarId, params.fallbackDurationMins)

    const qs = new URLSearchParams({
      startDate: String(startMs),
      endDate: String(endMs),
      timezone: params.timezone,
    })
    if (params.userId) qs.set('userId', params.userId)
    if (params.sendSeatsPerSlot) qs.set('sendSeatsPerSlot', 'true')

    const data = await ghlFetch<Record<string, { slots: Record<string, number> } | string>>(
      `/calendars/${params.calendarId}/free-slots?${qs}`
    )

    const result: Record<string, GHLBookingSlot[]> = {}
    for (const [dateKey, value] of Object.entries(data)) {
      if (dateKey === 'traceId' || typeof value !== 'object' || !value.slots) continue
      result[dateKey] = []
      for (const [startTime, spotsOpen] of Object.entries(value.slots)) {
        const slotEndMs = new Date(startTime).getTime() + durationMins * 60 * 1000
        result[dateKey].push({
          startTime,
          // Same offset-bearing shape GHL uses for startTime, so callers can read
          // the wall-clock time straight off the string.
          endTime: formatInTimeZone(slotEndMs, params.timezone, "yyyy-MM-dd'T'HH:mm:ssxxx"),
          available: spotsOpen > 0,
          spotsOpen,
        })
      }
      result[dateKey].sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime())
    }

    return result
  } catch {
    return {}
  }
}

/**
 * Who to assign a new appointment on this calendar to.
 *
 * GHL_DEFAULT_ASSIGNEE_ID used to be hardcoded into every appointment we
 * created, which held only for as long as that one user stayed on every
 * calendar. The moment a calendar's host is changed in GHL the id is a user who
 * isn't on it any more, and appointments start being assigned to nobody useful
 * or rejected outright — with nothing in LinkUp to change, because the id was a
 * constant in the source.
 *
 * So the calendar is asked first, off the same cached read that supplies its
 * booking rules. The constant is now only the fallback: for a calendar we
 * couldn't read (GHL down mid-booking) or one that names nobody, an assignee we
 * know existed once beats sending none at all.
 *
 * That read is cached for GHL_CAL_RULES_TTL_MS (30 min), so changing a
 * calendar's host takes up to half an hour to reach bookings. Bounded and
 * self-healing, unlike a constant in the source, and not worth a fresh GHL call
 * on every booking for a setting that changes a few times a year.
 */
async function resolveAppointmentAssignee(calendarId: string): Promise<string | null> {
  const rules = await getCalendarBookingRules(calendarId)
  if (rules?.assigneeId) return rules.assigneeId

  logger.warn('No assignee on calendar; falling back to the default', {
    action: 'ghl_calendar_assignee',
    metadata: { calendarId, fallback: GHL_DEFAULT_ASSIGNEE_ID || null },
  })
  return GHL_DEFAULT_ASSIGNEE_ID || null
}

export async function createBooking(params: {
  calendarId: string
  contact: { id: string; email: string; phone?: string | null }
  /** false: name the contact by id only (admin-added players). Default true. */
  sendContactDetails?: boolean
  startTime: string   // "YYYY-MM-DDTHH:MM:SS±HHMM"
  endTime: string     // "YYYY-MM-DDTHH:MM:SS±HHMM"
  title: string
  timezone: string
  address?: string
}): Promise<string> {
  // Read from the calendar rather than baked in, so changing a calendar's host
  // in GHL is the whole of the change.
  const assigneeId = await resolveAppointmentAssignee(params.calendarId)

  const data = await ghlFetch<{ id: string }>(
    '/calendars/events/appointments',
    {
      method: 'POST',
      body: JSON.stringify({
        calendarId: params.calendarId,
        locationId: GHL_LOCATION_ID,
        contactId: params.contact.id,
        // contactId alone names the contact; GHL reads the rest from the record
        // it holds. The details ride along only where asked for and there's
        // an address. An admin adding a player asks for none: what they typed
        // can clash with another contact (GHL refuses a duplicate email or
        // phone), and the contact is GHL's record, not ours to rewrite.
        ...(params.contact.email && params.sendContactDetails !== false
          ? { contact: { id: params.contact.id, email: params.contact.email, phone: params.contact.phone ?? null } }
          : {}),
        title: params.title,
        calendarNotes: '',
        internalNote: '',
        startTime: params.startTime,
        endTime: params.endTime,
        selectedTimezone: params.timezone,
        appointmentStatus: 'confirmed',
        ignoreFreeSlotValidation: true,
        ignoreDateRange: true,
        // GHL's own "booked" emails arrived with the venue, date and tee time
        // blank. The app sends its own confirmations now (bookingConfirmed /
        // bookingCreatedForAdmins, from POST /api/bookings/create), so GHL's
        // would only be a second, emptier copy. Reminders are the app's too
        // (cron/booking-reminders); GHL's own calendar reminder is switched off
        // (switchOffGHLCalendarReminders), and toNotify doesn't reach it.
        toNotify: false,
        source: GHL_OPPORTUNITY_SOURCE,
        channel: 'web_app',
        calendarProviderId: GHL_CALENDAR_PROVIDER_ID,
        // Omitted entirely when we have nobody. assignedUserId is optional on
        // this endpoint, so letting GHL assign from the calendar's own staffing
        // beats naming a user who may no longer be on it.
        ...(assigneeId ? { userId: assigneeId, assignedUserId: assigneeId } : {}),
        address: params.address ?? '',
        overrideLocationConfig: false,
        isCustomRecurring: false,
      }),
    }
  )
  if (!data.id) throw new GHLError('createBooking returned no event id', ErrorCode.GHL_UNAVAILABLE)
  return data.id
}

export async function cancelBooking(eventId: string, contactId?: string): Promise<boolean> {
  try {
    await ghlFetch(`/calendars/events/appointments/${eventId}`, {
      method: 'PUT',
      body: JSON.stringify({
        appointmentStatus: 'cancelled',
        ...(contactId ? { contact: { id: contactId } } : {}),
        toNotify: true,
        channel: 'web_app',
        source: GHL_OPPORTUNITY_SOURCE,
      }),
    })
    return true
  } catch {
    return false
  }
}

// Moves an existing appointment to a new start/end — an admin moving a round to
// another day. Same endpoint as cancelBooking; free-slot validation is skipped
// for the same reason createBooking skips it: the seats were already reserved
// on our side, and GHL's calendar doesn't know about our daily cap.
export async function rescheduleBooking(eventId: string, params: {
  startTime: string   // "YYYY-MM-DDTHH:MM:SS±HHMM"
  endTime: string
  timezone: string
}): Promise<boolean> {
  try {
    await ghlFetch(`/calendars/events/appointments/${eventId}`, {
      method: 'PUT',
      body: JSON.stringify({
        startTime: params.startTime,
        endTime: params.endTime,
        selectedTimezone: params.timezone,
        ignoreFreeSlotValidation: true,
        ignoreDateRange: true,
        toNotify: true,
        channel: 'web_app',
        source: GHL_OPPORTUNITY_SOURCE,
      }),
    })
    return true
  } catch (err) {
    logger.warn('rescheduleBooking failed', {
      action: 'ghl_booking_reschedule',
      errorMessage: String(err),
      metadata: { eventId },
    })
    return false
  }
}

// Hard-deletes a GHL appointment/event (as opposed to cancelBooking, which
// only flips its status to "cancelled"). Used when an admin removes a booking
// outright. Returns true when the appointment is gone — including when GHL
// reports it as already deleted (404) — so the caller can proceed to remove
// the Supabase row. Returns false only on a genuine failure.
export async function deleteBooking(eventId: string): Promise<boolean> {
  try {
    await ghlFetch(`/calendars/events/appointments/${eventId}`, { method: 'DELETE' })
    return true
  } catch (err) {
    // The appointment no longer exists in GHL — treat as already deleted.
    if (err instanceof GHLError && err.context?.['statusCode'] === 404) {
      logger.info('deleteBooking: appointment already gone in GHL', {
        action: 'ghl_booking_delete',
        metadata: { eventId },
      })
      return true
    }
    logger.warn('deleteBooking failed', {
      action: 'ghl_booking_delete',
      errorMessage: String(err),
      metadata: { eventId },
    })
    return false
  }
}

export async function getContactBookings(contactId: string): Promise<GHLCalendarEvent[]> {
  try {
    const now = Date.now()
    const future = now + 60 * 24 * 60 * 60 * 1000
    const data = await ghlFetch<{ events: GHLCalendarEvent[] }>(
      `/calendars/events?locationId=${GHL_LOCATION_ID}&contactId=${contactId}&startTime=${now}&endTime=${future}`
    )
    return data.events ?? []
  } catch {
    return []
  }
}

// ---- Users (raw fetch — the SDK's users API needs agency scope) ----
//
// A host is a person at a club, and the club's calendar has to be staffed by
// somebody: GHL assigns every appointment to a user, and a calendar with nobody
// on it hands its bookings to whoever the fallback assignee happens to be. So
// approving a host provisions them a GHL user, and the calendar for their venue
// is created with that user on it.
//
// Everything here is best-effort by design. Creating a user needs an
// agency-scoped token (GHL_COMPANY_ID); a location-scoped install can read
// users but not create them. When that's the case we log and carry on — the
// host's role in LinkUp is the hosts row, not the GHL user, and an approval
// must not fail because a second system wouldn't take a write.

export interface GHLUser {
  id: string
  firstName?: string | null
  lastName?: string | null
  email?: string | null
}

/** Every user on this location. Empty when GHL can't be read. */
export async function listGHLUsers(): Promise<GHLUser[]> {
  try {
    const data = await ghlFetch<{ users?: GHLUser[] }>(`/users/?locationId=${GHL_LOCATION_ID}`)
    return data.users ?? []
  } catch (err) {
    logger.warn('listGHLUsers failed', { action: 'ghl_user_list', errorMessage: String(err) })
    return []
  }
}

/** The location user with this email, or null. Case-insensitive, as GHL is. */
export async function findGHLUserByEmail(email: string): Promise<GHLUser | null> {
  const wanted = email.trim().toLowerCase()
  if (!wanted) return null
  const users = await listGHLUsers()
  return users.find(u => (u.email ?? '').trim().toLowerCase() === wanted) ?? null
}

/**
 * A password GHL will accept for a user it is about to email a set-up link to.
 *
 * Never stored and never shown: the host signs in to GHL through its own
 * password reset, exactly as a user an admin created by hand would. This exists
 * only because the create endpoint requires the field.
 */
function generateUserPassword(): string {
  const bytes = randomBytes(18).toString('base64url')
  // GHL wants upper, lower, digit and symbol; base64url covers the first three
  // between them, so the tail guarantees the rest.
  return `Lu${bytes}9!`
}

/**
 * Creates a GHL user on this location. Returns null — without throwing — when
 * the token has no agency scope, which is the ordinary case for a
 * location-scoped install.
 */
export async function createGHLUser(params: {
  firstName: string
  lastName: string
  email: string
  phone?: string | null
}): Promise<GHLUser | null> {
  if (!GHL_COMPANY_ID) {
    logger.warn('GHL user not created: GHL_COMPANY_ID is not set', {
      action: 'ghl_user_create',
      metadata: { email: params.email },
    })
    return null
  }

  try {
    const data = await ghlFetch<{ id?: string; user?: GHLUser }>('/users/', {
      method: 'POST',
      body: JSON.stringify({
        companyId: GHL_COMPANY_ID,
        firstName: params.firstName,
        lastName: params.lastName,
        email: params.email,
        password: generateUserPassword(),
        ...(params.phone ? { phone: params.phone } : {}),
        // 'account' + 'user': a member of this one location with no agency
        // rights. A host staffs their own calendar; they don't administer GHL.
        type: 'account',
        role: 'user',
        locationIds: [GHL_LOCATION_ID],
        permissions: {
          appointmentsEnabled: true,
          contactsEnabled: true,
          dashboardStatsEnabled: true,
        },
        scopes: [
          "calendars.readonly",
          "calendars.write",
          "calendars/events.write",
          "calendars/groups.write",
          "calendars/resources.write",
          "calendars/settings.write"
        ],
        scopesAssignedToOnly: [],
        source: "location_team",
      }),
    })
    const user = data.user ?? (data.id ? { id: data.id } : null)
    if (!user?.id) {
      logger.warn('createGHLUser returned no id', { action: 'ghl_user_create', metadata: { email: params.email } })
      return null
    }
    return user
  } catch (err) {
    logger.warn('createGHLUser failed', {
      action: 'ghl_user_create',
      errorMessage: String(err),
      metadata: { email: params.email },
    })
    return null
  }
}

/**
 * The GHL user for this person, reusing one that already exists.
 *
 * A host is very often already a GHL user — staff, a partner, someone set up by
 * hand before this existed — and creating a second account on the same email is
 * both refused by GHL and the wrong thing to want.
 */
export async function ensureGHLUser(params: {
  firstName: string
  lastName: string
  email: string
  phone?: string | null
}): Promise<{ user: GHLUser; created: boolean } | null> {
  const existing = await findGHLUserByEmail(params.email)
  if (existing) return { user: existing, created: false }

  const created = await createGHLUser(params)
  return created ? { user: created, created: true } : null
}

// ---- Calendar management (raw fetch) ------------------------

/**
 * Creates the venue's booking calendar in GHL.
 *
 * The body is the shape every LinkUp calendar is set up in — booking form,
 * redirect, auto-confirm, guests counted rather than seated individually — with
 * the venue's own scheduling numbers dropped in. What used to be typed into the
 * GHL dashboard by hand for each new club is now this object, so two clubs
 * can't end up configured differently by accident.
 *
 * Logged on both sides. This runs inside an approval or a host's submission,
 * where a silent failure looks like the calendar simply never existing — so the
 * attempt, the id it produced, and the reason it didn't are all traceable
 * without reproducing the request.
 */
/**
 * A calendar slug GHL will accept, given the ones already in use.
 *
 * GHL requires a calendar's slug to be unique across the location, and rejects
 * a duplicate outright ("Calendar slug is already taken", 400). Ours is the
 * course slug, which is unique in our own database but says nothing about what
 * else is in the GHL account — a calendar made by hand, one left behind by a
 * course that was deleted here, or one from an earlier attempt whose id we
 * failed to store.
 *
 * So the base is used when it's free and numbered when it isn't: aviara,
 * aviara-2, aviara-3. Pure, so the numbering can be tested without GHL.
 */
export function uniqueCalendarSlug(
  base: string,
  taken: Iterable<string | null | undefined>,
  limit = 50,
): string {
  const root = normaliseSlug(base) || 'calendar'
  const used = new Set(
    Array.from(taken)
      .map(s => normaliseSlug(s ?? ''))
      .filter(Boolean),
  )

  if (!used.has(root)) return root
  for (let n = 2; n <= limit; n++) {
    const candidate = `${root}-${n}`
    if (!used.has(candidate)) return candidate
  }
  // Past the limit, stop counting and take the clock. A slug nobody reads is
  // better than a course that can't be published.
  return `${root}-${Date.now().toString(36)}`
}

/** Lower-case, hyphenated, and free of anything a URL would have to escape. */
export function normaliseSlug(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
}

/** True when GHL rejected a create because the slug was already in use. */
export function isSlugTakenError(err: unknown): boolean {
  const context = (err as GHLError)?.context
  if (context?.['statusCode'] !== 400) return false
  const body = context['body'] as { message?: unknown } | undefined
  const message = Array.isArray(body?.message) ? body?.message.join(' ') : body?.message
  return typeof message === 'string' && /slug is already taken/i.test(message)
}

export async function createGHLCalendar(params: {
  name: string
  slug: string
  eventTitle?: string
  eventColor: string
  seatsPerClass?: number | null
  /**
   * GHL users to staff the calendar with — the host of the venue it's being
   * created for. Without one, every appointment falls back to
   * GHL_DEFAULT_ASSIGNEE_ID (see resolveAppointmentAssignee), which is a user
   * with no connection to the club. The first id is the primary.
   */
  teamMemberIds?: string[]
}): Promise<string> {
  // Where the round is played. One address for every calendar — see
  // GHL_CALENDAR_LOCATION for why it isn't the course's own.
  const locationConfiguration = {
    kind: 'custom',
    location: GHL_CALENDAR_LOCATION,
    position: 0,
    zoomOauthId: '',
    meetingId: 'custom_0',
  }

  // GHL keeps the location on the team member as well as on the calendar, and
  // it is the member's copy that ends up on the appointment — without it an
  // assigned round shows no venue, however the calendar itself is configured.
  // The shared meetingId is what pairs the two.
  const teamMembers = (params.teamMemberIds ?? [])
    .filter(Boolean)
    .map((userId, index) => ({
      userId,
      priority: 0.5,
      isPrimary: index === 0,
      locationConfigurations: [locationConfiguration],
      meetingLocation: GHL_CALENDAR_LOCATION,
    }))

  // A slug GHL will take. The account is checked first so the common case gets
  // the clean name; the POST below still retries, because that check is a
  // snapshot and cannot see everything the location holds.
  //
  // Both fields are read: GHL exposes the booking widget under widgetSlug, but
  // a calendar made through the dashboard can carry a plain slug too, and
  // either will collide.
  const existing = await listCalendars()
  const existingSlugs = existing.flatMap(c => [c.slug, c.widgetSlug])
  let slug = uniqueCalendarSlug(params.slug, existingSlugs)

  if (slug !== normaliseSlug(params.slug)) {
    // Worth a line rather than a silent rename. A venue only reaches here when
    // no calendar id is stored against it, so a taken slug means GHL already
    // holds a calendar we have lost track of — an earlier create whose id
    // never got saved, or one made by hand. The numbered calendar works, but
    // the orphan is still there and someone should look.
    logger.warn('Calendar slug already in use; creating a numbered one', {
      action: 'ghl_calendar_create.slug_renamed',
      metadata: { name: params.name, requestedSlug: normaliseSlug(params.slug), using: slug },
    })
  }

  const body = {
    isActive: true,
    locationId: GHL_LOCATION_ID,
    groupId: GHL_CALENDAR_PROVIDER_ID,
    name: params.name,
    // The booking widget's address. GHL takes this rather than `slug` on
    // create — the plain field is what the dashboard writes, and sending it
    // here is what produced "Calendar slug is already taken".
    widgetSlug: slug,
    calendarType: 'class_booking',
    widgetType: 'default',
    eventTitle: params.eventTitle || GHL_CALENDAR_EVENT_TITLE,
    eventColor: params.eventColor,
    ...(teamMembers.length ? { teamMembers } : {}),
    locationConfigurations: [locationConfiguration],
    // The booking rules, the same on every venue. Each is a number and its own
    // unit, exactly as GHL stores it — nothing converts between units in either
    // direction. Written out rather than spread in from GHL_CALENDAR_RULES so
    // the payload GHL receives is readable here, at the POST.
    slotDuration: GHL_CALENDAR_RULES.slotDuration,
    slotDurationUnit: GHL_CALENDAR_RULES.slotDurationUnit,
    slotInterval: GHL_CALENDAR_RULES.slotInterval,
    slotIntervalUnit: GHL_CALENDAR_RULES.slotIntervalUnit,
    allowBookingFor: GHL_CALENDAR_RULES.allowBookingFor,
    allowBookingForUnit: GHL_CALENDAR_RULES.allowBookingForUnit,
    allowBookingAfter: GHL_CALENDAR_RULES.allowBookingAfter,
    allowBookingAfterUnit: GHL_CALENDAR_RULES.allowBookingAfterUnit,
    preBuffer: GHL_CALENDAR_RULES.preBuffer,
    preBufferUnit: GHL_CALENDAR_RULES.preBufferUnit,
    slotBuffer: GHL_CALENDAR_RULES.slotBuffer,
    slotBufferUnit: GHL_CALENDAR_RULES.slotBufferUnit,
    // Seats on one tee time.
    //
    // GHL's dashboard sends appointmentPerSlot: 'number_of_guest' here — the UI
    // control for "capacity is however many guests are on the booking" — but
    // the API validates the field as a number and rejects the string outright
    // (422: "appointmentPerSlot must be a number conforming to the specified
    // constraints"). So the number is what goes, and guestType still collects
    // the guest count on the booking form.
    //
    // seats_per_class is the one scheduling column with no database default, so
    // a club a host proposed has none — hence the fallback rather than an
    // omitted field, which is what produced the 422 in the first place.
    guestType: 'count_only',
    appointmentPerSlot: params.seatsPerClass ?? GHL_CALENDAR_APPOINTMENTS_PER_SLOT,
    enableRecurring: false,
    formId: GHL_CALENDAR_FORM_ID,
    stickyContact: true,
    isLivePaymentMode: false,
    autoConfirm: true,
    shouldSendAlertEmailsToAssignedMember: false,
    allowReschedule: true,
    allowCancellation: true,
    shouldAssignContactToTeamMember: true,
    shouldSkipAssigningContactForExisting: false,
    formSubmitType: 'RedirectURL',
    formSubmitRedirectURL: GHL_CALENDAR_REDIRECT_URL,
    formSubmitThanksMessage: GHL_CALENDAR_THANKS_MESSAGE,
  }

  logger.info('Creating GHL calendar', {
    action: 'ghl_calendar_create.start',
    metadata: {
      name: params.name,
      slug,
      requestedSlug: params.slug,
      groupId: GHL_CALENDAR_PROVIDER_ID,
      teamMembers: teamMembers.map(m => m.userId),
      slotDuration: `${body.slotDuration} ${body.slotDurationUnit}`,
      slotInterval: `${body.slotInterval} ${body.slotIntervalUnit}`,
      allowBookingFor: `${body.allowBookingFor} ${body.allowBookingForUnit}`,
      allowBookingAfter: `${body.allowBookingAfter} ${body.allowBookingAfterUnit}`,
      appointmentPerSlot: body.appointmentPerSlot,
    },
  })

  // Listing calendars can come back empty — it swallows its own errors — and
  // a slug can be taken by something the list doesn't return. Either way GHL
  // says so on the POST, and the answer is the same: take the next number.
  const SLUG_ATTEMPTS = 5
  const tried: string[] = []

  let data: { calendar?: { id: string }; id?: string } | null = null
  for (let attempt = 1; attempt <= SLUG_ATTEMPTS; attempt++) {
    tried.push(slug)
    try {
      data = await ghlFetch<{ calendar?: { id: string }; id?: string }>('/calendars/', {
        method: 'POST',
        body: JSON.stringify({ ...body, widgetSlug: slug }),
      })
      break
    } catch (err) {
      if (isSlugTakenError(err) && attempt < SLUG_ATTEMPTS) {
        slug = uniqueCalendarSlug(params.slug, [...existingSlugs, ...tried])
        logger.warn('GHL calendar slug taken, retrying with the next one', {
          action: 'ghl_calendar_create.slug_taken',
          metadata: { name: params.name, tried, next: slug },
        })
        continue
      }
      // ghlFetch logs the status line; this says which calendar it was for, and
      // carries GHL's own rejection body where there is one.
      logger.error('GHL calendar creation failed', {
        action: 'ghl_calendar_create.failed',
        errorMessage: String(err),
        metadata: {
          name: params.name,
          slug,
          requestedSlug: params.slug,
          tried,
          statusCode: (err as GHLError)?.context?.['statusCode'] ?? null,
          ghlResponse: (err as GHLError)?.context?.['body'] ?? null,
        },
      })
      throw err
    }
  }

  if (!data) {
    throw new GHLError('createGHLCalendar exhausted slug attempts', ErrorCode.GHL_UNAVAILABLE)
  }

  const id = (data.calendar?.id ?? (data as { id?: string }).id) ?? ''
  if (!id) {
    logger.error('GHL calendar creation returned no id', {
      action: 'ghl_calendar_create.no_id',
      metadata: { name: params.name, slug, response: data },
    })
    throw new GHLError('createGHLCalendar returned no id', ErrorCode.GHL_UNAVAILABLE)
  }

  logger.info('GHL calendar created', {
    action: 'ghl_calendar_create.ok',
    metadata: {
      calendarId: id,
      name: params.name,
      slug,
      requestedSlug: params.slug,
      teamMembers: teamMembers.map(m => m.userId),
    },
  })
  await switchOffGHLCalendarReminders(id)
  return id
}

// GHL gives a new calendar its own reminder email, 10 minutes before the
// appointment; the app sends the reminders (see ./calendar-notifications).
// Best-effort: the calendar is made and the venue usable either way, so a
// failure is logged for someone to switch it off in GHL by hand.
export async function switchOffGHLCalendarReminders(calendarId: string): Promise<void> {
  try {
    const notifications = await ghlFetch<GHLCalendarNotification[]>(`/calendars/${calendarId}/notifications`)
    const ids = remindersToSwitchOff(Array.isArray(notifications) ? notifications : [])
    for (const notificationId of ids) {
      await ghlFetch(`/calendars/${calendarId}/notifications/${notificationId}`, {
        method: 'PUT',
        body: JSON.stringify({ isActive: false }),
      })
    }
    logger.info('GHL calendar reminders switched off', {
      action: 'ghl_calendar_reminders_off',
      metadata: { calendarId, switchedOff: ids.length },
    })
  } catch (err) {
    logger.warn('Could not switch off GHL calendar reminders', {
      action: 'ghl_calendar_reminders_off.failed',
      errorMessage: String(err),
      metadata: { calendarId },
    })
  }
}

export async function createCalendarGroup(params: {
  name: string
  slug: string
  description?: string | null
}): Promise<string> {
  const data = await ghlFetch<{ group?: { id: string } }>('/calendars/groups', {
    method: 'POST',
    body: JSON.stringify({
      name: params.name,
      slug: params.slug,
      locationId: GHL_LOCATION_ID,
      ...(params.description ? { description: params.description } : {}),
    }),
  })
  const id = data.group?.id ?? ''
  if (!id) throw new GHLError('createCalendarGroup returned no id', ErrorCode.GHL_UNAVAILABLE)
  return id
}

// ---- Calendar availability schedules ------------------------
//
// A calendar decides what to offer from the working hours of the users staffing
// it, and a GHL user's default is every weekday, all day. A host is at the club
// on the handful of dates they listed, at one tee time each, so without this the
// venue's calendar offers members slots on days nobody will be there.
//
// A schedule is a named set of date rules attached to one user and one or more
// calendars. See availabilityRules in src/lib/hosts/schedule.ts for how a host's
// rounds become those rules.

/** The name every host availability schedule is created under. */
const SCHEDULE_NAME = 'Custom schedule'

/**
 * One date the user is available on, and the intervals within it.
 *
 * Declared here rather than imported from src/lib/hosts so this module keeps
 * knowing nothing about hosts; AvailabilityRule there is the same shape.
 */
export interface GHLScheduleRule {
  type: 'date'
  /** 'YYYY-MM-DD'. */
  date: string
  /** 'HH:MM' each. */
  intervals: Array<{ from: string; to: string }>
}

/**
 * Writes a user's availability on a calendar, and returns the schedule's id.
 *
 * With `scheduleId` this replaces that schedule; without one it creates a new
 * one. A failed replace falls through to a create rather than giving up — a
 * schedule someone deleted in GHL by hand would otherwise leave the host's
 * availability permanently stale, and a duplicate is the lesser problem.
 *
 * Best-effort like the rest of the calendar setup: returns null and logs rather
 * than throwing, because a host's rounds are already listed and a schedule that
 * didn't take must not undo them.
 */
export async function setGHLCalendarSchedule(params: {
  calendarId: string
  userId: string
  timezone: string
  rules: GHLScheduleRule[]
  scheduleId?: string | null
}): Promise<string | null> {
  const schedule = {
    rules: params.rules,
    name: SCHEDULE_NAME,
    timezone: params.timezone,
    calendarIds: [params.calendarId],
  }

  // The two endpoints disagree about the other two fields, and both are strict.
  //
  // Create needs locationId and userId — it rejects a body without locationId as
  // a 401 "Location ID is required", which reads like an auth failure and isn't.
  // Update takes neither: it answers a body carrying them with a 422 naming both
  // ("property locationId should not exist"). The schedule it is updating
  // already knows its location and its user, so there is nothing to restate.
  const send = async (path: string, method: 'POST' | 'PUT'): Promise<string | null> => {
    const data = await ghlFetch<{ id?: string; schedule?: { id?: string }; _id?: string }>(path, {
      method,
      body: JSON.stringify(
        method === 'POST'
          ? { locationId: GHL_LOCATION_ID, userId: params.userId, ...schedule }
          : schedule,
      ),
    })
    // Create answers with { schedule: { id } }; take a bare id too rather than
    // depend on the envelope.
    return data?.schedule?.id ?? data?.id ?? data?._id ?? null
  }

  if (params.scheduleId) {
    try {
      const id = await send(`/calendars/schedules/${params.scheduleId}`, 'PUT')
      logger.info('Calendar availability schedule updated', {
        action: 'ghl_schedule.updated',
        metadata: {
          calendarId: params.calendarId,
          userId: params.userId,
          scheduleId: params.scheduleId,
          dates: params.rules.length,
        },
      })
      return id ?? params.scheduleId
    } catch (err) {
      logger.warn('Calendar availability schedule update failed; creating a new one', {
        action: 'ghl_schedule.update_failed',
        errorMessage: String(err),
        metadata: { calendarId: params.calendarId, scheduleId: params.scheduleId },
      })
    }
  }

  try {
    const id = await send('/calendars/schedules', 'POST')
    logger.info('Calendar availability schedule created', {
      action: 'ghl_schedule.created',
      metadata: {
        calendarId: params.calendarId,
        userId: params.userId,
        scheduleId: id,
        dates: params.rules.length,
      },
    })
    return id
  } catch (err) {
    logger.error('Calendar availability schedule not set', {
      action: 'ghl_schedule.failed',
      errorMessage: String(err),
      metadata: {
        calendarId: params.calendarId,
        userId: params.userId,
        dates: params.rules.length,
      },
    })
    return null
  }
}

export async function deleteGHLCalendar(calendarId: string): Promise<boolean> {
  try {
    await ghlFetch(`/calendars/${calendarId}`, { method: 'DELETE' })
    return true
  } catch {
    return false
  }
}

// ---- Payments (raw fetch — SDK payment API differs) ---------

export async function chargeForBooking(params: {
  contactId: string
  amountCents: number
  description: string
}): Promise<string | null> {
  try {
    const data = await ghlFetch<{ payment: { id: string; status: string } }>('/payments/orders', {
      method: 'POST',
      body: JSON.stringify({
        locationId: GHL_LOCATION_ID,
        contactId: params.contactId,
        amount: params.amountCents,
        currency: 'usd',
        description: params.description,
        paymentMethod: 'card_on_file',
      }),
    })
    return data.payment?.status === 'succeeded' ? data.payment.id : null
  } catch {
    return null
  }
}

// ---- Contacts list (paginated, by tag) ----------------------

export async function listContactsByTag(tag: string): Promise<GHLContact[]> {
  const all: GHLContact[] = []
  let startAfterId: string | undefined

  for (;;) {
    const qs = new URLSearchParams({ locationId: GHL_LOCATION_ID, tag, limit: '100' })
    if (startAfterId) qs.set('startAfterId', startAfterId)

    const data = await ghlFetch<{
      contacts?: GHLContact[]
      meta?: { startAfterId?: string; nextPage?: boolean }
    }>(`/contacts?${qs}`)

    const page = data.contacts ?? []
    all.push(...page)

    if (!data.meta?.nextPage || page.length === 0) break
    startAfterId = data.meta.startAfterId
  }

  return all
}

// ---- Avi-Play Pipeline (Opportunities) ----------------------

export async function createOpportunity(params: {
  contactId: string
  title: string
  pipelineId: string
  stageId: string
  monetaryValue?: number
  customFields?: Array<{ id: string; fieldValue: string }>
}): Promise<string> {
  const data = await ghlFetch<{ opportunity: { id: string } }>('/opportunities/', {
    method: 'POST',
    body: JSON.stringify({
      pipelineId: params.pipelineId,
      locationId: GHL_LOCATION_ID,
      name: params.title,
      pipelineStageId: params.stageId,
      status: 'open',
      contactId: params.contactId,
      source: GHL_OPPORTUNITY_SOURCE,
      assignedTo: GHL_DEFAULT_ASSIGNEE_ID,
      ...(params.monetaryValue !== undefined ? { monetaryValue: params.monetaryValue } : {}),
      ...(params.customFields?.length ? { customFields: params.customFields } : {}),
    }),
  })
  if (!data.opportunity?.id) throw new GHLError('createOpportunity returned no id', ErrorCode.GHL_UNAVAILABLE)
  return data.opportunity.id
}

export async function updateOpportunityStage(
  opportunityId: string,
  stageId: string,
  status?: 'open' | 'won' | 'lost' | 'abandoned'
): Promise<boolean> {
  try {
    await ghlFetch(`/opportunities/${opportunityId}`, {
      method: 'PUT',
      body: JSON.stringify({
        pipelineStageId: stageId,
        ...(status ? { status } : {}),
      }),
    })
    return true
  } catch (err) {
    logger.warn('updateOpportunityStage failed', { action: 'ghl_opportunity_update', errorMessage: String(err) })
    return false
  }
}

// ---- Tags list (for admin UI multi-select) ------------------

export async function listLocationTags(): Promise<{ id: string; name: string }[]> {
  try {
    const data = await ghlFetch<{ tags?: { id: string; name: string }[] }>(
      `/locations/${GHL_LOCATION_ID}/tags`
    )
    return data.tags ?? []
  } catch {
    return []
  }
}

// ---- Calendar list (for admin UI calendar selector) ---------

// Every booking rule is a number and its own unit, which is how GHL takes them
// on create and how it hands them back. Nothing converts between units in
// either direction: the pair is sent as it reads and read as it was sent, and
// the unit is carried alongside the number so whatever displays it can say
// "6 months" rather than a bare 6.
export interface GHLCalendarSummary {
  id: string
  name: string
  calendarType: string
  slug: string | null
  /** The booking widget's own slug. Distinct from `slug`, and also unique. */
  widgetSlug?: string | null
  groupId: string | null
  // Booking settings returned by GHL on the calendar object, each with its unit
  slotInterval: number | null
  slotIntervalUnit: string | null
  slotDuration: number | null
  slotDurationUnit: string | null
  preBuffer: number | null
  preBufferUnit: string | null
  slotBuffer: number | null
  slotBufferUnit: string | null
  appoinmentPerSlot: number | null
  allowBookingAfter: number | null
  allowBookingAfterUnit: string | null
  allowBookingFor: number | null
  allowBookingForUnit: string | null
  // Who the calendar is staffed by. GHL's docs for GET /calendars/{id} don't
  // expand the calendar object's child attributes, so these are typed as
  // optional and read tolerantly — see pickCalendarAssignee.
  teamMembers?: Array<{
    userId?: string | null
    priority?: number | null
    isPrimary?: boolean | null
    selected?: boolean | null
  }> | null
  // Single-owner calendars carry the user directly rather than as a team.
  userId?: string | null
  assignedUserId?: string | null
}

/**
 * The user a calendar's appointments should be assigned to.
 *
 * Pure and exported so the picking can be tested without GHL: the shape here is
 * the part we're least sure of, since the Get Calendar docs don't expand the
 * calendar object's child attributes.
 *
 * Order: a team member the calendar marks as primary or selected, then the first
 * team member with a user id, then a single-owner calendar's own user. Priority
 * is deliberately not used to rank — on a round-robin calendar it's a
 * distribution weight, not a seniority, so "highest priority" would be a
 * misreading rather than a better guess.
 */
export function pickCalendarAssignee(cal: GHLCalendarSummary | null | undefined): string | null {
  if (!cal) return null

  const members = (cal.teamMembers ?? []).filter(m => !!m?.userId)
  const flagged = members.find(m => m.isPrimary === true || m.selected === true)
  if (flagged?.userId) return flagged.userId
  const first = members[0]
  if (first?.userId) return first.userId

  return cal.assignedUserId?.trim() || cal.userId?.trim() || null
}

// ---- Calendar booking rules ---------------------------------
// The GHL calendar is the source of truth for how long a round runs. Each rule
// is a number in its field's own unit — see GHLCalendarSummary — so it is read
// as sent.
//
// Only the three rules something actually acts on are lifted out. The rest are
// on GHLCalendarSummary, where the admin calendar panel reads them straight
// from GHL to display; giving them a second home here meant three more fields
// that nothing ever read.

export interface CalendarBookingRules {
  /** One tee time, in minutes — GHL_CALENDAR_RULES.slotDuration's unit. */
  slotDurationMins: number | null
  seatsPerSlot: number | null
  /**
   * The user this calendar's appointments should be assigned to, as GHL has it
   * right now. Null when the calendar names nobody or couldn't be read.
   */
  assigneeId: string | null
}

// Reads one calendar's booking rules. Cached — a calendar's rules change only
// when an admin edits them in GHL. Returns null
// if GHL is unreachable or the calendar is gone, so callers can fall back.
export async function getCalendarBookingRules(calendarId: string): Promise<CalendarBookingRules | null> {
  if (!calendarId) return null

  return withCache(
    getCache(GHL_CAL_RULES_NS),
    ghlCalendarRulesKey(calendarId),
    async (): Promise<CalendarBookingRules | null> => {
      try {
        const data = await ghlFetch<{ calendar?: GHLCalendarSummary }>(`/calendars/${calendarId}`)
        const cal = data.calendar
        if (!cal) return null

        // A zero or a missing value is "GHL doesn't say", not "zero minutes".
        const slotDuration =
          typeof cal.slotDuration === 'number' && cal.slotDuration > 0 ? cal.slotDuration : null

        return {
          slotDurationMins: slotDuration,
          seatsPerSlot:     cal.appoinmentPerSlot ?? null,
          assigneeId:       pickCalendarAssignee(cal),
        }
      } catch {
        return null
      }
    },
    GHL_CAL_RULES_TTL_MS,
  )
}

// The round duration to use for a course, in minutes. Prefers the live GHL
// calendar; falls back to the duration last synced onto the course row when
// GHL is unreachable.
export async function resolveMeetingDurationMins(
  calendarId: string,
  fallbackMins: number,
): Promise<number> {
  const rules = await getCalendarBookingRules(calendarId)
  return rules?.slotDurationMins ?? fallbackMins
}

export async function listCalendars(): Promise<GHLCalendarSummary[]> {
  try {
    // Fetch all calendars for this location then also try the groups endpoint
    // to ensure we get every calendar including those in groups.
    const [calsData, groupsData] = await Promise.allSettled([
      ghlFetch<{ calendars?: GHLCalendarSummary[] }>(`/calendars/?locationId=${GHL_LOCATION_ID}`),
      ghlFetch<{ groups?: { id: string; calendars?: GHLCalendarSummary[] }[] }>(
        `/calendars/groups?locationId=${GHL_LOCATION_ID}`
      ),
    ])

    const cals: GHLCalendarSummary[] = calsData.status === 'fulfilled' ? (calsData.value.calendars ?? []) : []

    // Merge in any calendars found in groups that aren't in the main list
    if (groupsData.status === 'fulfilled') {
      for (const group of groupsData.value.groups ?? []) {
        for (const cal of group.calendars ?? []) {
          if (!cals.find(c => c.id === cal.id)) cals.push({ ...cal, groupId: group.id })
        }
      }
    }

    return cals
  } catch {
    return []
  }
}

// ---- Workflow ID constants ----------------------------------

export const GHL_WORKFLOWS = {
  SEND_MAGIC_LINK:      process.env.GHL_WORKFLOW_MAGIC_LINK ?? '',
  WELCOME_NEW_MEMBER:   process.env.GHL_WORKFLOW_WELCOME ?? '',
  REFERRAL_INVITE:      process.env.GHL_WORKFLOW_REFERRAL ?? '',
  BOOKING_CONFIRMATION: process.env.GHL_WORKFLOW_BOOKING_CONFIRM ?? '',
  FOCUS_LINKUP_2W:      process.env.GHL_WORKFLOW_FOCUS_2W ?? '',
  FOCUS_LINKUP_1W:      process.env.GHL_WORKFLOW_FOCUS_1W ?? '',
}
