// What GET /api/insights returns, as the dashboard's components read it.

import type { Level, Mix, MixSlot, Stage } from '@/lib/insights/mix'

export interface InsightsCommunity {
  id: string
  name: string
  decisionMakerMin: number
  startupMax: number
  enterpriseMax: number
}

export interface InsightsMember {
  id: string
  name: string
  email: string | null
  title: string | null
  company: string | null
  industry: string | null
  companySize: string | null
  slotIds: string[]
  level: Level | null
  stage: Stage | null
  needsClassifying: boolean
  suggested: { slotIds: string[]; level: Level | null; stage: Stage | null }
}

export interface InsightsResponse {
  isAdmin: boolean
  communities: { id: string; name: string }[]
  community: InsightsCommunity | null
  mix: Mix | null
  levels: { value: Level; label: string; hint: string }[]
  stages: { value: Stage; label: string }[]
  /** Admins only. */
  slots?: MixSlot[]
  members?: InsightsMember[]
}
