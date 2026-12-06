// Which events at a lead host's venue the lead host should be put down as hosting.
// Pure, so it's tested. The route is /api/calendar/manage/hosts.
//
// Offered ticked: events with no host, where it takes nobody's slot. Not ticked,
// with why: somebody else hosting (it may be deliberate), no slot free, or a
// second slot for the lead host on one day (they play once; each event they host
// takes one of its slots). Refused: the lead host signed up with guests, who
// aren't counted on a host's own sign-up.

import { effectiveTeeTime, takenSlots, totalSlots, type RegistrationRow } from './rules'

export interface HostEvent {
  id: string
  course_id: string
  event_date: string
  tee_time: string
  actual_tee_time: string | null
  foursomes: number
  host_member_id: string | null
}

export type HostReg = Pick<RegistrationRow, 'event_id' | 'member_id' | 'guests' | 'status'>

export interface HostChange {
  id: string
  date: string
  tee_time: string
  host: string | null
  lead: string
  note: 'other_host' | 'full' | 'second_slot' | 'guests' | null
  /** Suggested. */
  tick: boolean
}

export function planLeadHosts(events: readonly HostEvent[], regs: readonly HostReg[], leads: ReadonlyMap<string, string>): HostChange[] {
  const of = (e: HostEvent) => regs.filter(r => r.event_id === e.id && r.status === 'joined')
  const day = (e: HostEvent) => `${e.course_id} ${e.event_date}`
  // The days the lead host already has a slot.
  const taken = new Set<string>()
  for (const e of events) {
    const lead = leads.get(e.course_id)
    if (lead && (e.host_member_id === lead || of(e).some(r => r.member_id === lead))) taken.add(day(e))
  }

  const out: HostChange[] = []
  for (const e of [...events].sort((a, b) => `${a.event_date} ${effectiveTeeTime(a)}`.localeCompare(`${b.event_date} ${effectiveTeeTime(b)}`))) {
    const lead = leads.get(e.course_id)
    if (!lead || e.host_member_id === lead) continue
    const mine = of(e).find(r => r.member_id === lead)
    const full = takenSlots({ host_member_id: lead }, of(e)) > totalSlots(e)
    const note: HostChange['note'] =
      mine && mine.guests > 0 ? 'guests'
      : e.host_member_id ? 'other_host'
      : full ? 'full'
      : !mine && taken.has(day(e)) ? 'second_slot'
      : null
    if (note === null) taken.add(day(e))
    out.push({ id: e.id, date: e.event_date, tee_time: effectiveTeeTime(e), host: e.host_member_id, lead, note, tick: note === null })
  }
  return out
}
