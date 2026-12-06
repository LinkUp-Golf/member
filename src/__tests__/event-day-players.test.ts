import { describe, it, expect } from 'vitest'
import { dayFaces, faceStack, venueDays, type EventPlayer } from '@/lib/events/day-players'

const p = (id: string, over: Partial<EventPlayer> = {}): EventPlayer => ({ id, name: id, host: false, guests: 0, ...over })
const ev = (players: EventPlayer[], venue = 'Aviara', foursomes = 1) => ({
  venue: { id: venue, name: venue },
  foursomes,
  slots_total: foursomes * 4,
  slots_taken: players.reduce((n, x) => n + 1 + x.guests, 0),
  players,
})

describe('venueDays', () => {
  it('lists separate tee times at one venue together, each person once', () => {
    const [day, ...rest] = venueDays([
      ev([p('Greg', { host: true }), p('Zoe')]),
      ev([p('Greg', { host: true }), p('Amy', { guests: 1 })]),
    ], 'Zoe')
    expect(rest).toEqual([])
    expect(day!.players.map(x => x.name)).toEqual(['Greg', 'Zoe', 'Amy'])
    expect(day).toMatchObject({ slotsTaken: 5, slotsTotal: 8, foursomes: 2 })
  })

  it('leads with the first foursome’s host when a day has two hosts', () => {
    const [day] = venueDays([
      ev([p('Zed', { host: true }), p('Amy')]),
      ev([p('Abe', { host: true }), p('Bea')]),
    ], null)
    expect(day!.players.map(x => x.name)).toEqual(['Zed', 'Abe', 'Amy', 'Bea'])
  })

  it('reads the same for one event with several foursomes', () => {
    const [day] = venueDays([ev([p('Greg', { host: true }), p('Amy')], 'Aviara', 3)], null)
    expect(day).toMatchObject({ foursomes: 3, slotsTotal: 12 })
    expect(day!.players).toHaveLength(2)
  })

  it('gives each venue its own list, by name', () => {
    expect(venueDays([ev([p('A')], 'Santaluz'), ev([p('A')], 'Aviara')], null).map(d => d.venueName)).toEqual(['Aviara', 'Santaluz'])
  })

  it('adds guests up, and is tentative only when every place is', () => {
    const [day] = venueDays([
      ev([p('A', { guests: 1, tentative: true }), p('B', { tentative: true })]),
      ev([p('A', { guests: 2 }), p('B', { tentative: true })]),
    ], null)
    expect(day!.players).toMatchObject([
      { name: 'A', guests: 3, tentative: false },
      { name: 'B', guests: 0, tentative: true },
    ])
  })

  it('does not change the events it is given', () => {
    const a = p('A', { guests: 1 })
    venueDays([ev([a]), ev([p('A', { guests: 2 })])], null)
    expect(a.guests).toBe(1)
  })
})

describe('dayFaces', () => {
  it('puts the reader first and hosts last, across venues', () => {
    const faces = dayFaces([
      ev([p('Greg', { host: true }), p('Amy'), p('Zoe')]),
      ev([p('Amy')], 'Santaluz'),
    ], 'Zoe')
    expect(faces.map(f => f.name)).toEqual(['Zoe', 'Amy', 'Greg'])
  })
})

describe('faceStack', () => {
  it('shows everyone who fits', () => {
    expect(faceStack([1, 2, 3], 3)).toEqual({ shown: [1, 2, 3], more: 0 })
  })
  it('gives the last circle to the count', () => {
    expect(faceStack([1, 2, 3, 4], 3)).toEqual({ shown: [1, 2], more: 2 })
  })
})
