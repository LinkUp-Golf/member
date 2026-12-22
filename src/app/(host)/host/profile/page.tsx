'use client'

// Host → Your Host Profile (Greg, 2026-12-22): how a host is introduced to
// members on /meet-the-hosts, filled in from GHL, plus who they keep out of
// their events. Saving the profile writes to GHL first. The photo saves as soon
// as it's picked, and exclusions and exceptions save on their own, as on
// Host → Members, which works on the same lists.
// API: /api/host/profile, /api/profile/avatar, /api/host/restrictions.

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { AdminPageHeader } from '@/components/admin/AdminUI'
import Avatar from '@/components/ui/Avatar'
import { ContentLoader } from '@/components/ui/Loading'
import { ExclusionsCard } from '@/components/hosts/ExclusionsCard'
import { ExceptionsCard } from '@/components/hosts/ExceptionsCard'
import { errorMessage } from '@/lib/errors/error-message'
import { useProfile } from '@/hooks/useProfile'
import { HOST_MESSAGE_MAX_LENGTH, MEMBERS_SEE_HOSTS, type HostProfileForm } from '@/lib/hosts/profile'
import type { ExclusionSubject, HostChoice, HostExclusions } from '@/lib/hosts/exclusions'

type Person = ExclusionSubject & { id: string; name: string; choice: HostChoice }
type FieldKey = Exclude<keyof HostProfileForm, 'message'>

const FIELDS: { key: FieldKey; label: string; hint?: string; type?: string; placeholder?: string; autoComplete?: string }[] = [
  { key: 'first_name', label: 'First name', autoComplete: 'given-name' },
  { key: 'last_name', label: 'Last name', autoComplete: 'family-name' },
  { key: 'role_title', label: 'Title', autoComplete: 'organization-title' },
  { key: 'business_name', label: 'Business name', autoComplete: 'organization' },
  { key: 'club_name', label: 'Name of club' },
  { key: 'club_website', label: 'Club website', type: 'url', placeholder: 'www.yourclub.com' },
  { key: 'club_town', label: 'Location', hint: 'The town your club is in' },
  { key: 'linkedin_url', label: 'LinkedIn profile', type: 'url', placeholder: 'linkedin.com/in/yourname' },
]

const input = 'mt-1.5 w-full rounded-xl border border-gray-200 bg-white px-3 py-2.5 text-base text-gray-900 outline-none focus:border-green-700'
const card = 'rounded-xl border border-gray-100 bg-white p-4 sm:p-5'

export default function HostProfilePage() {
  const { refetch } = useProfile()
  const [saved, setSaved] = useState<HostProfileForm | null>(null)
  const [form, setForm] = useState<HostProfileForm | null>(null)
  const [photo, setPhoto] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch('/api/host/profile')
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setError(errorMessage(json, 'Could not load your profile.')); return }
      setSaved(json.profile)
      setForm(json.profile)
      setPhoto(json.avatar_url ?? null)
    } catch {
      setError('Could not load your profile.')
    }
  }, [])
  useEffect(() => { void load() }, [load])

  const set = (key: keyof HostProfileForm, value: string) => {
    setForm(f => (f ? { ...f, [key]: value } : f))
    setResult(null)
  }
  const changed = !!form && !!saved && (Object.keys(saved) as (keyof HostProfileForm)[]).some(k => form[k].trim() !== saved[k])
  const tooLong = (form?.message.length ?? 0) > HOST_MESSAGE_MAX_LENGTH

  const save = async () => {
    setSaving(true)
    setResult(null)
    try {
      const res = await fetch('/api/host/profile', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      })
      const json = await res.json().catch(() => ({}))
      if (res.ok) {
        setSaved(json.profile)
        setForm(json.profile)
        setResult({ ok: true, text: MEMBERS_SEE_HOSTS ? 'Saved. Members see this on Meet Our Hosts.' : 'Saved. For now only hosts can see Meet Our Hosts.' })
        void refetch()
      } else {
        setResult({ ok: false, text: errorMessage(json, 'Could not save.') })
      }
    } catch {
      setResult({ ok: false, text: 'Could not save. Check your connection and try again.' })
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="mx-auto max-w-3xl p-4 sm:p-8">
      <AdminPageHeader
        title="Your Host Profile"
        description="This is how members get to know you. Check what we have and change anything that isn’t right."
        action={<Link href="/meet-the-hosts" className="text-sm font-medium text-green-800 underline">{MEMBERS_SEE_HOSTS ? 'See what members see' : 'See how it will look'}</Link>}
      />

      {error && (
        <div role="alert" className="mb-4 rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
          {error} <button type="button" className="underline" onClick={() => void load()}>Try again</button>
        </div>
      )}
      {!form && !error && <ContentLoader />}

      {form && saved && (
        <div className="space-y-6">
          <PhotoCard form={saved} photo={photo} onUploaded={url => { setPhoto(url); void refetch() }} />

          <form className={card} onSubmit={e => { e.preventDefault(); void save() }}>
            <h2 className="font-semibold text-gray-900">Your details</h2>
            <div className="mt-4 grid gap-4 sm:grid-cols-2">
              {FIELDS.map(f => (
                <div key={f.key} className="min-w-0">
                  <label htmlFor={`host-${f.key}`} className="block text-sm font-medium text-gray-700">{f.label}</label>
                  <input
                    id={`host-${f.key}`}
                    className={input}
                    value={form[f.key]}
                    disabled={saving}
                    inputMode={f.type === 'url' ? 'url' : undefined}
                    autoCapitalize={f.type === 'url' ? 'none' : undefined}
                    autoComplete={f.autoComplete ?? 'off'}
                    placeholder={f.placeholder}
                    aria-describedby={f.hint ? `host-${f.key}-hint` : undefined}
                    onChange={e => set(f.key, e.target.value)}
                  />
                  {f.hint && <p id={`host-${f.key}-hint`} className="mt-1 text-xs text-gray-500">{f.hint}</p>}
                </div>
              ))}
            </div>

            <label htmlFor="host-message" className="mt-5 block text-sm font-medium text-gray-700">Message to members</label>
            <textarea
              id="host-message"
              rows={7}
              className={`${input} resize-y`}
              value={form.message}
              disabled={saving}
              placeholder="Tell members about your club, what a round with you is like, and who you’d like to meet."
              onChange={e => set('message', e.target.value)}
            />
            <p className={`mt-1 text-xs ${tooLong ? 'text-red-600' : 'text-gray-500'}`}>
              {form.message.length.toLocaleString('en-US')} of {HOST_MESSAGE_MAX_LENGTH.toLocaleString('en-US')} characters
            </p>

            {result && !result.ok && <p role="alert" className="mt-3 text-sm text-red-700">{result.text}</p>}
            <div className="mt-4 flex flex-wrap items-center gap-3">
              <button type="submit" disabled={!changed || saving || tooLong} className="min-h-[44px] rounded-xl bg-green-900 px-6 text-sm font-semibold text-white disabled:opacity-40">
                {saving ? 'Saving…' : 'Save'}
              </button>
              {changed && !saving ? <span className="text-sm text-gray-500">Not saved yet.</span>
                : result?.ok ? <span role="status" className="text-sm text-green-800">{result.text}</span> : null}
            </div>
          </form>

          <KeepOut />
        </div>
      )}
    </div>
  )
}

function PhotoCard({ form, photo, onUploaded }: { form: HostProfileForm; photo: string | null; onUploaded: (url: string) => void }) {
  const file = useRef<HTMLInputElement>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const upload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const picked = e.target.files?.[0]
    e.target.value = ''
    if (!picked) return
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(picked.type)) { setError('Choose a JPEG, PNG or WebP picture.'); return }
    if (picked.size > 5 * 1024 * 1024) { setError('Choose a picture of 5 MB or less.'); return }
    setBusy(true)
    setError(null)
    try {
      const data = new FormData()
      data.append('file', picked)
      const res = await fetch('/api/profile/avatar', { method: 'POST', body: data })
      const json = await res.json().catch(() => ({}))
      if (res.ok) onUploaded(json.avatarUrl)
      else setError(errorMessage(json, 'Could not upload the picture.'))
    } catch {
      setError('Could not upload the picture. Check your connection and try again.')
    } finally {
      setBusy(false)
    }
  }

  return (
    <section aria-labelledby="host-photo" className={`${card} flex items-center gap-4`}>
      <Avatar firstName={form.first_name} lastName={form.last_name} avatarUrl={photo} size="xl" />
      <div className="min-w-0">
        <h2 id="host-photo" className="font-semibold text-gray-900">Profile picture</h2>
        <button type="button" disabled={busy} onClick={() => file.current?.click()} className="mt-2 min-h-[44px] rounded-xl border border-gray-200 px-4 text-sm font-semibold text-gray-700 hover:border-green-700 disabled:opacity-40">
          {busy ? 'Uploading…' : photo ? 'Change picture' : 'Upload picture'}
        </button>
        <input ref={file} type="file" aria-label="Profile picture" accept="image/jpeg,image/png,image/webp" className="sr-only" tabIndex={-1} onChange={e => void upload(e)} />
        {error && <p role="alert" className="mt-2 text-sm text-red-700">{error}</p>}
      </div>
    </section>
  )
}

/** Exclusions, and the members let in in spite of them. Never shown to members. */
function KeepOut() {
  const [people, setPeople] = useState<Person[] | null>(null)
  const [exclusions, setExclusions] = useState<HostExclusions | null>(null)
  const [suggested, setSuggested] = useState<string[]>([])
  const [error, setError] = useState<string | null>(null)

  const load = useCallback(async () => {
    setError(null)
    try {
      const res = await fetch('/api/host/restrictions')
      const json = await res.json().catch(() => ({}))
      if (!res.ok) { setError(errorMessage(json, 'Could not load your exclusions.')); return }
      setPeople(json.members ?? [])
      setExclusions(json.exclusions)
      setSuggested(json.suggested_words ?? [])
    } catch {
      setError('Could not load your exclusions.')
    }
  }, [])
  useEffect(() => { void load() }, [load])

  if (error) {
    return (
      <div role="alert" className="rounded-xl border border-red-100 bg-red-50 px-4 py-3 text-sm text-red-700">
        {error} <button type="button" className="underline" onClick={() => void load()}>Try again</button>
      </div>
    )
  }
  if (!people || !exclusions) return <ContentLoader />
  return (
    <>
      <ExclusionsCard
        saved={exclusions}
        suggested={suggested}
        people={people}
        onSaved={setExclusions}
        title="Exclusions"
        intro="Industries and jobs to keep out of your events, such as competitors. This isn’t part of your public profile, and nobody is told. It covers people who join LinkUp later too."
        letInHint="Someone you’d like to let in? Save, then add them under Exceptions below."
      />
      <ExceptionsCard
        exclusions={exclusions}
        people={people}
        onChoice={(id, choice) => setPeople(list => (list ?? []).map(p => (p.id === id ? { ...p, choice } : p)))}
      />
    </>
  )
}
