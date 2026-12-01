'use client'

// The fields for a club that isn't on LinkUp yet: shared by Add a club on the
// Host's events screen and by the Become a Host form. Rules in
// src/lib/hosts/new-linkup.ts. How members pay isn't asked: a host's club is
// set up as paid at the club.

import {
  NEW_LINKUP_NAME_MAX,
  NEW_LINKUP_WEBSITE_MAX,
  type NewClubErrors,
  type NewClubValues,
} from '@/lib/hosts/new-linkup'

export default function NewClubFields({ value, onChange, errors = {}, tone = 'neutral', idPrefix }: {
  value: NewClubValues
  onChange: (next: NewClubValues) => void
  errors?: NewClubErrors
  /** 'member' matches the member app's forms. */
  tone?: 'neutral' | 'member'
  idPrefix: string
}) {
  const member = tone === 'member'
  const labelCls = member ? 'text-xs text-green-900/50 mb-1.5 block' : 'block text-xs font-medium text-gray-600 mb-1'
  const field = member ? 'input' : 'input text-sm'
  return (
    <div className="space-y-4">
      <div>
        <label htmlFor={`${idPrefix}-name`} className={labelCls}>Club name *</label>
        <input
          id={`${idPrefix}-name`}
          type="text"
          className={field}
          maxLength={NEW_LINKUP_NAME_MAX}
          value={value.name}
          onChange={e => onChange({ ...value, name: e.target.value })}
        />
        {errors.name && <p className="text-xs text-red-500 mt-1">{errors.name}</p>}
      </div>
      <div>
        <label htmlFor={`${idPrefix}-website`} className={labelCls}>Website</label>
        <input
          id={`${idPrefix}-website`}
          type="url"
          className={field}
          placeholder="https://… (optional)"
          maxLength={NEW_LINKUP_WEBSITE_MAX}
          value={value.website}
          onChange={e => onChange({ ...value, website: e.target.value })}
        />
        {errors.website && <p className="text-xs text-red-500 mt-1">{errors.website}</p>}
      </div>
    </div>
  )
}
