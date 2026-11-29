'use client'

// Whether the community calendar has replaced Book for members, handed down
// from the (app) layout, which reads it on the server (src/lib/calendar/live.ts).

import { createContext, useContext } from 'react'

const CalendarLiveContext = createContext(false)

export function CalendarLiveProvider({ live, children }: { live: boolean; children: React.ReactNode }) {
  return <CalendarLiveContext.Provider value={live}>{children}</CalendarLiveContext.Provider>
}

/** True once members book through the community calendar; false outside the provider. */
export function useCalendarLive(): boolean {
  return useContext(CalendarLiveContext)
}
