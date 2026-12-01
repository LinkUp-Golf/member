'use client'

// A host asking for a club that isn't on LinkUp yet: its name and website, no
// dates (Greg, 2026-11-30). An admin sets it up and approves it, the host is
// told, and then they post events there. API: POST /api/courses/request.

import { useState } from 'react'
import { AdminButton } from '@/components/admin/AdminUI'
import NewClubFields from '@/components/host/NewClubFields'
import { Modal } from '@/components/calendar/ManageEvents'
import { clubRequest, emptyNewClub, validateNewClub, type NewClubErrors } from '@/lib/hosts/new-linkup'

export default function ProposeClub({ onClose, onSaved, onError }: {
  onClose: () => void
  onSaved: (msg: string) => void
  onError: (msg: string) => void
}) {
  const [club, setClub] = useState(emptyNewClub)
  const [errors, setErrors] = useState<NewClubErrors>({})
  const [saving, setSaving] = useState(false)

  async function save() {
    const errs = validateNewClub(club)
    setErrors(errs)
    if (Object.keys(errs).length) return
    setSaving(true)
    const res = await fetch('/api/courses/request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(clubRequest(club)),
    })
    const json = await res.json().catch(() => ({}))
    setSaving(false)
    if (!res.ok) return onError(json.error ?? 'Could not send that club.')
    onSaved(`${club.name.trim()} sent. We’ll tell you when it’s set up.`)
  }

  return (
    <Modal title="Add a club" onClose={onClose}>
      <p className="mb-4 text-sm text-gray-600">
        For a club that isn’t on LinkUp yet. We’ll set it up and tell you, then you can post events there.
      </p>
      <NewClubFields value={club} onChange={next => { setClub(next); setErrors({}) }} errors={errors} idPrefix="propose-club" />
      <div className="mt-5 flex justify-end gap-2">
        <AdminButton label="Close" variant="ghost" onClick={onClose} />
        <AdminButton label={saving ? 'Sending…' : 'Send'} disabled={saving} onClick={() => void save()} />
      </div>
    </Modal>
  )
}
