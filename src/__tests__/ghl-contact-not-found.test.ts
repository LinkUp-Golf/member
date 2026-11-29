import { describe, it, expect } from 'vitest'
import { ghlErrorStatus, isContactNotFoundError } from '@/lib/ghl/client'

// GHL answers a deleted or merged contact with 400 "Contact not found for
// id:…" (as the SDK throws it: statusCode at the top, the body in
// `response`). Reading only 404 made every missing contact look like an
// outage (2026-11-29).

const sdkError = (statusCode: number, message: string) =>
  Object.assign(new Error(message), { statusCode, response: { message, error: 'Bad Request', statusCode } })

describe('GHL contact not found', () => {
  it('reads the status the SDK puts at the top, or axios puts in response', () => {
    expect(ghlErrorStatus(sdkError(400, 'x'))).toBe(400)
    expect(ghlErrorStatus({ response: { status: 503 } })).toBe(503)
    expect(ghlErrorStatus(new Error('network'))).toBeUndefined()
  })

  it('recognises GHL\'s 400 "Contact not found" and a 404', () => {
    expect(isContactNotFoundError(sdkError(400, 'Contact not found for id:6UpZkX8LVruZfvT0eB5W'))).toBe(true)
    expect(isContactNotFoundError({ statusCode: 400, response: { error: 'Contact with id abc not found' } })).toBe(true)
    expect(isContactNotFoundError({ response: { status: 404 } })).toBe(true)
  })

  it('does not mistake other failures for a missing contact', () => {
    expect(isContactNotFoundError(sdkError(400, 'locationId is required'))).toBe(false)
    expect(isContactNotFoundError(sdkError(401, 'Invalid JWT'))).toBe(false)
    expect(isContactNotFoundError(new Error('socket hang up'))).toBe(false)
  })
})
