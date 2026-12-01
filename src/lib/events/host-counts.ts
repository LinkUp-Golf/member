// A Host's calendar events in numbers, for their dashboard. Pure, so it's tested.

export interface HostEventCounts {
  /** Ahead and not confirmed with the course yet. */
  unconfirmed: number
  upcoming: number
  played: number
  cancelled: number
}

export function hostEventCounts(
  events: readonly { event_date: string; status: string; confirmed_with_course: boolean }[],
  today: string,
): HostEventCounts {
  const live = events.filter(e => e.status !== 'cancelled')
  const ahead = live.filter(e => e.status === 'scheduled' && e.event_date >= today)
  return {
    unconfirmed: ahead.filter(e => !e.confirmed_with_course).length,
    upcoming: ahead.length,
    played: live.length - ahead.length,
    cancelled: events.length - live.length,
  }
}
