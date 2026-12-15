import { describe, it, expect } from 'vitest'
import { NIGHT_TEE_TIME_ERROR, editNeedsCapCheck, exceedsDailyCap, isNightTeeTime, parseEventInput, parseEventPatch, parseTime } from '@/lib/events/input'

const VENUE = '6640add3-7ac2-4f90-a34c-14f3c4924336'
const HOST = '81d39e02-4549-4fe6-b79c-20d8879c43bc'

describe('parseEventInput', () => {
  const good = { course_id: VENUE, event_date: '2027-01-20', tee_time: '12:08', foursomes: 1, price: '150', host_member_id: HOST }

  it('accepts a complete event, normalising time and price', () => {
    expect(parseEventInput(good)).toEqual({
      ok: true,
      value: { course_id: VENUE, event_date: '2027-01-20', tee_time: '12:08:00', foursomes: 1, price: 150, host_member_id: HOST, notes: null },
    })
  })

  it('allows no price and no host (a public course)', () => {
    const r = parseEventInput({ ...good, price: '', host_member_id: '' })
    expect(r.ok && r.value.price).toBeNull()
    expect(r.ok && r.value.host_member_id).toBeNull()
  })

  it('names what is wrong', () => {
    expect(parseEventInput({ ...good, course_id: 'x' })).toEqual({ ok: false, error: 'Pick a venue.' })
    expect(parseEventInput({ ...good, event_date: '2027-13-40' })).toMatchObject({ ok: false })
    expect(parseEventInput({ ...good, tee_time: '1:30 PM' })).toEqual({ ok: false, error: 'Enter a tee time.' })
    expect(parseEventInput({ ...good, foursomes: 0 })).toMatchObject({ ok: false })
    expect(parseEventInput({ ...good, price: '-5' })).toMatchObject({ ok: false })
    expect(parseEventInput({ ...good, host_member_id: 'nobody' })).toEqual({ ok: false, error: 'Pick the host from the list.' })
  })
})

describe('parseEventPatch', () => {
  it('changes only what is sent', () => {
    expect(parseEventPatch({ price: 175 })).toEqual({ ok: true, value: { price: 175 } })
    expect(parseEventPatch({ confirmed_with_course: true, actual_tee_time: '12:30' })).toEqual({
      ok: true, value: { confirmed_with_course: true, actual_tee_time: '12:30:00' },
    })
    expect(parseEventPatch({ actual_tee_time: '' })).toEqual({ ok: true, value: { actual_tee_time: null } })
  })
})

describe('parseTime', () => {
  it('reads 24-hour times only', () => {
    expect(parseTime('13:30')).toBe('13:30:00')
    expect(parseTime('09:05:00')).toBe('09:05:00')
    expect(parseTime('24:00')).toBeNull()
  })
})

describe('exceedsDailyCap', () => {
  it('compares the day’s slots with the venue cap', () => {
    expect(exceedsDailyCap(0, 3, 15)).toBe(false) // 12
    expect(exceedsDailyCap(12, 1, 15)).toBe(true) // 16
    expect(exceedsDailyCap(8, 1, 12)).toBe(false) // 12
  })
})

describe('editNeedsCapCheck', () => {
  const ev = { event_date: '2026-12-18', course_id: VENUE, foursomes: 1 }

  it('lets a save that adds no slots through, even on a day past the cap', () => {
    // Aviara's Dec 18: 4 foursomes against a cap of 15, and every save was refused.
    expect(editNeedsCapCheck(ev, { ...ev })).toBe(false)
    expect(editNeedsCapCheck({ ...ev, foursomes: 2 }, { ...ev, foursomes: 1 })).toBe(false)
  })

  it('checks a save that adds slots to a day', () => {
    expect(editNeedsCapCheck(ev, { ...ev, foursomes: 2 })).toBe(true)
    expect(editNeedsCapCheck(ev, { ...ev, event_date: '2026-12-19' })).toBe(true)
    expect(editNeedsCapCheck(ev, { ...ev, course_id: HOST })).toBe(true)
  })
})

describe('night tee times', () => {
  it('refuses 9 PM to before 5 AM — almost always AM typed for PM', () => {
    for (const t of ['00:08:00', '04:59:00', '21:00:00', '23:30:00']) expect(isNightTeeTime(t)).toBe(true)
    for (const t of ['05:00:00', '07:30:00', '12:08:00', '20:59:00']) expect(isNightTeeTime(t)).toBe(false)
  })

  it('applies to a new event, an edit, and the actual tee time', () => {
    const base = { course_id: VENUE, event_date: '2027-01-20', tee_time: '00:08', foursomes: 1 }
    expect(parseEventInput(base)).toEqual({ ok: false, error: NIGHT_TEE_TIME_ERROR })
    expect(parseEventPatch({ tee_time: '00:08' })).toEqual({ ok: false, error: NIGHT_TEE_TIME_ERROR })
    expect(parseEventPatch({ actual_tee_time: '22:15' })).toEqual({ ok: false, error: NIGHT_TEE_TIME_ERROR })
    expect(parseEventPatch({ tee_time: '12:08' })).toMatchObject({ ok: true })
  })
})
