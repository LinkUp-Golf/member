export const dynamic = 'force-dynamic'
export const fetchCache = 'force-no-store' // else Supabase reads are cached for a year (CLAUDE.md, gotcha 7)

// GET /api/cron/host-assessments
// Runs daily at 16:00 UTC, 8 or 9 AM in San Diego (vercel.json; public in
// middleware, checks CRON_SECRET).
//
//   1. Hosts newly due for an assessment (src/lib/hosts/assessment.ts): one
//      message to the admins naming them all. Each host is announced once,
//      until a decision, or until they post and later fall due again.
//   2. Revoked hosts whose grace days are over, or who joined or are hosts
//      again: the grace tag comes off. Someone who did neither is a guest from
//      then on. GHL unreachable leaves them for tomorrow.
//
// It never ends a host: only an admin's Revoke does.
// `?dry=1` reports without changing or sending anything; `?now=<ISO>` runs as
// of another moment.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { createAdminClient } from '@/lib/supabase-server'
import { getContactByIdStrict, removeContactTagsStrict } from '@/lib/ghl/client'
import { invalidateMembershipCache } from '@/lib/auth/ghl-validator'
import { graceIsOver, graceTagsHeld } from '@/lib/hosts/assessment'
import { assessmentToday, loadAssessments } from '@/lib/hosts/assessment-store'
import { notifyAdmins } from '@/lib/notify'
import { NotificationTemplates } from '@/lib/push'
import { syncMember } from '@/lib/sync'
import { repairContactId } from '@/lib/sync/contact-repair'
import { logger } from '@/lib/logger'

export const maxDuration = 60

interface GraceRow {
  id: string
  member_id: string
  grace_ends_on: string
  member: { ghl_contact_id: string | null } | { ghl_contact_id: string | null }[] | null
}

export async function GET(request: NextRequest) {
  if (request.headers.get('authorization') !== `Bearer ${process.env.CRON_SECRET}`) {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  }
  const dry = request.nextUrl.searchParams.get('dry') === '1'
  const nowParam = request.nextUrl.searchParams.get('now')
  const now = nowParam && !Number.isNaN(Date.parse(nowParam)) ? new Date(nowParam) : new Date()
  const today = assessmentToday(now)
  const admin = createAdminClient()
  const log = logger.child({ action: 'cron.host_assessments' })

  let announced: string[] = []
  const errors: string[] = []
  try {
    const hosts = await loadAssessments(admin, today)
    // Posted since they were announced: the next time they fall due is news again.
    const settled = hosts.filter(h => h.state !== 'due' && h.notified).map(h => h.id)
    if (!dry && settled.length) await admin.from('hosts').update({ assessment_notified_at: null }).in('id', settled)

    const fresh = hosts.filter(h => h.state === 'due' && !h.notified)
    if (dry) {
      announced = fresh.map(h => h.name)
    } else if (fresh.length) {
      const { data: claimed, error } = await admin
        .from('hosts')
        .update({ assessment_notified_at: now.toISOString() })
        .in('id', fresh.map(h => h.id))
        .is('assessment_notified_at', null)
        .select('id')
      if (error) throw new Error(error.message)
      const mine = new Set((claimed ?? []).map(r => r.id as string))
      announced = fresh.filter(h => mine.has(h.id)).map(h => h.name)
      if (announced.length) await notifyAdmins(NotificationTemplates.hostsToAssessForAdmins(announced))
    }
  } catch (err) {
    errors.push(err instanceof Error ? err.message : String(err))
    log.error('Hosts not assessed', { errorMessage: errors[0] })
  }

  let graceEnded = 0
  let failed = 0
  const { data: graces, error: gracesError } = await admin
    .from('host_assessments')
    .select('id, member_id, grace_ends_on, member:members!host_assessments_member_id_fkey(ghl_contact_id)')
    .not('grace_ends_on', 'is', null)
    .is('grace_ended_at', null)
  if (gracesError) {
    errors.push(gracesError.message)
    log.error('Grace days unreadable', { errorMessage: gracesError.message })
  }
  for (const g of (graces ?? []) as unknown as GraceRow[]) {
    try {
      const contactId = (Array.isArray(g.member) ? g.member[0] : g.member)?.ghl_contact_id ?? null
      const contact = (contactId ? await getContactByIdStrict(contactId) : null)
        ?? (dry ? null : await repairContactId(admin, g.member_id, contactId))
      const tags = contact?.tags ?? []
      if (!graceIsOver(g.grace_ends_on, tags, today)) continue
      if (!dry) {
        if (contact) {
          const held = graceTagsHeld(tags)
          await removeContactTagsStrict(contact.id, held)
          await syncMember({
            contact: { ...contact, tags: tags.filter(t => !held.includes(t)) },
            userId: g.member_id,
            ctx: { supabase: admin, requestId: `host-grace-${g.id}` },
          })
          await invalidateMembershipCache(g.member_id)
        }
        const { error } = await admin.from('host_assessments').update({ grace_ended_at: now.toISOString() }).eq('id', g.id)
        if (error) throw new Error(error.message)
      }
      graceEnded++
    } catch (err) {
      failed++
      log.warn('Grace left for the next run', { errorMessage: String(err), metadata: { assessment_id: g.id } })
    }
  }

  const summary = { ok: errors.length === 0, dry, today, announced: announced.length, grace_ended: graceEnded, failed }
  log.info('host-assessments complete', { metadata: summary })
  return NextResponse.json(
    { ...summary, ...(dry ? { names: announced } : {}), ...(errors.length ? { errors } : {}) },
    { status: errors.length ? 500 : 200 },
  )
}
