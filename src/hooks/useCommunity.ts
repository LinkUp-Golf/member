'use client'

// Which community a member is looking at (Greg, 2026-12-05): the app opens on
// their own community (calendar, directory, venues), and the community filter
// switches to another, one at a time. Any member may join any community's
// events for now; a home-only versus travel membership may come later.
//
// Shared by every screen through a module-level store, and remembered on this
// device, so switching on the calendar also switches the directory. GET
// /api/communities gives the list and the member's own (`home`).

import { useEffect, useState, useSyncExternalStore } from 'react'

export interface CommunityOption {
  id: string
  name: string
  slug: string
}

const KEY = 'linkup.community'

let communities: CommunityOption[] | null = null
let home: string | null = null
let loading: Promise<void> | null = null
let picked: string | null = null
const listeners = new Set<() => void>()

function emit() { listeners.forEach(l => l()) }

function subscribe(l: () => void) {
  listeners.add(l)
  return () => { listeners.delete(l) }
}

function load(): Promise<void> {
  loading ??= fetch('/api/communities')
    .then(r => (r.ok ? r.json() : { communities: [] }))
    .then((d: { communities?: CommunityOption[]; home?: string | null }) => {
      communities = d.communities ?? []
      home = d.home ?? communities[0]?.id ?? null
      try {
        const saved = window.localStorage.getItem(KEY)
        if (saved && communities.some(c => c.id === saved)) picked = saved
      } catch { /* private mode */ }
      emit()
    })
    .catch(() => { communities = []; emit() })
  return loading
}

/** The community shown: the one picked on this device, else the member's own. */
function current(): string | null {
  return picked ?? home
}

export function setCommunity(id: string) {
  picked = id
  try { window.localStorage.setItem(KEY, id) } catch { /* private mode */ }
  emit()
}

export function useCommunity(): {
  communities: CommunityOption[]
  /** The community shown, or null while loading or when there are none. */
  selected: string | null
  /** The member's own community. */
  home: string | null
  /** Whether there's a choice to make (more than one community). */
  enabled: boolean
  ready: boolean
  select: (id: string) => void
} {
  const [, force] = useState(0)
  useEffect(() => { void load().then(() => force(n => n + 1)) }, [])
  const selected = useSyncExternalStore(subscribe, current, () => null)
  const list = communities ?? []
  return {
    communities: list,
    selected,
    home,
    enabled: list.length > 1,
    ready: communities !== null,
    select: setCommunity,
  }
}

/**
 * Whether a venue belongs to the community shown. A venue with no community
 * shows in every one, and nothing is filtered while there's no choice.
 */
export function inCommunity(venueCommunityId: string | null | undefined, selected: string | null, enabled: boolean): boolean {
  return !enabled || !selected || !venueCommunityId || venueCommunityId === selected
}
