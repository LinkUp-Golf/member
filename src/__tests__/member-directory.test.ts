import { describe, it, expect } from 'vitest'
import { hasName } from '@/lib/members/directory'

describe('hasName', () => {
  it('lists anyone with a first or last name', () => {
    expect(hasName({ first_name: 'Greg', last_name: 'Lipper' })).toBe(true)
    expect(hasName({ first_name: '', last_name: 'Lipper' })).toBe(true)
    expect(hasName({ first_name: 'Greg', last_name: null })).toBe(true)
  })

  it('leaves out a member with no name at all', () => {
    expect(hasName({ first_name: '', last_name: '' })).toBe(false)
    expect(hasName({ first_name: '  ', last_name: null })).toBe(false)
    expect(hasName({})).toBe(false)
  })
})
