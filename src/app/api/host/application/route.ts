export const dynamic = 'force-dynamic'

// GET  /api/host/application — the caller's host row and the venues it grants.
// POST /api/host/application — become a host.
//
// There is no review: a member who submits this is a host, approved at the
// venues they ticked, when the request returns (Greg, 2026-11-30, asked again
// and kept). They post events from /host/events.
//
// It creates no GHL user, no GHL calendar and no rounds: the community calendar
// uses none of them. It does put the `host` tag on the GHL contact, which the
// login gate reads.
//
// The path keeps its name so an older client still reaches it.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { validateHostApplicationPayload, sanitiseText } from '@/lib/validation'
import { logger } from '@/lib/logger'
import { addTagToContact, getContactById } from '@/lib/ghl/client'
import { HOST_ROLE_TAG, hasHostTag } from '@/lib/ghl/tags'
import { ensureHostRow } from '@/lib/sync/roles.sync'
import type { AuthContext } from '@/lib/auth/types'
import type { Host } from '@/types'

interface VenueSummary {
  id: string
  name: string
  city: string | null
  approval_status: string
}

/** The venues a host may list rounds at. */
async function venuesForHost(
  admin: ReturnType<typeof createAdminClient>,
  hostId: string,
): Promise<VenueSummary[]> {
  const { data } = await admin
    .from('host_venues')
    .select('course:courses(id, name, city, approval_status)')
    .eq('host_id', hostId)

  return (data ?? [])
    .map(r => (Array.isArray(r.course) ? r.course[0] : r.course) as VenueSummary | null)
    .filter((c): c is VenueSummary => !!c)
    .sort((a, b) => a.name.localeCompare(b.name))
}

// skipGHLCheck: this is a status read, and the live GHL round-trip made it 503
// whenever GHL was unavailable — which the page turned into a blank "apply" form
// for someone who is already a host. The host workspace routes skip it too.
//
// Someone with no hosts row gets one look at their GHL contact first: the host
// tag is enough on its own (docs/decisions.md), so a tag that hasn't reached
// the app yet makes them a host here instead of showing them an application.
// getContactById answers null when GHL is down, which just means no change.
export const GET = withAuth(async (_req: NextRequest, ctx: AuthContext) => {
  const admin = createAdminClient()

  const loadHost = () =>
    admin
      .from('hosts')
      .select('id, name, status, venues_unrestricted')
      .eq('member_id', ctx.memberId)
      .maybeSingle()

  let { data: host, error: hostError } = await loadHost()

  if (!host && !hostError && ctx.ghlContactId) {
    const contact = await getContactById(ctx.ghlContactId)
    if (contact && hasHostTag(contact.tags ?? [])) {
      await ensureHostRow(ctx.memberId, contact, { supabase: admin, requestId: ctx.requestId })
      ;({ data: host, error: hostError } = await loadHost())
    }
  }
  if (hostError) {
    logger.error('Host status could not be read', {
      action: 'host.status.read_failed',
      userId: ctx.userId,
      errorMessage: hostError.message,
    })
    return NextResponse.json({ error: 'Could not load your host status.' }, { status: 500 })
  }

  // `application` is still in the response, always null, so a client that
  // hasn't been reloaded doesn't read undefined and render a broken card.
  return NextResponse.json({
    application: null,
    host: host ?? null,
    venues: host ? await venuesForHost(admin, host.id) : [],
  })
}, { skipGHLCheck: true })

export const POST = withAuth(async (req: NextRequest, ctx: AuthContext) => {
  const body = await req.json().catch(() => ({})) as {
    name?: string
    description?: string
    course_ids?: string[]
  }

  const { valid, errors } = validateHostApplicationPayload(body)
  if (!valid) return NextResponse.json({ error: errors[0] }, { status: 400 })

  const admin = createAdminClient()

  // Venues must be real courses, but need not be bookable yet: a club proposed
  // through Add a club exists as a `pending` course, and that is exactly the
  // venue being asked for.
  const requestedIds = Array.from(new Set(body.course_ids ?? []))
  let grantedVenueIds: string[] = []
  if (requestedIds.length) {
    const { data: validCourses } = await admin
      .from('courses')
      .select('id')
      .in('id', requestedIds)
      .eq('active', true)
      .in('approval_status', ['active', 'pending'])
    grantedVenueIds = (validCourses ?? []).map(c => c.id as string)
  }
  if (grantedVenueIds.length === 0) {
    return NextResponse.json({ error: 'Choose at least one valid venue.' }, { status: 400 })
  }

  const { data: member } = await admin
    .from('members')
    .select('first_name, last_name, ghl_contact_id, ghl_tags')
    .eq('id', ctx.memberId)
    .maybeSingle()

  // A host is named after the member. The form used to ask for a nickname,
  // which meant a host could appear under a name no other member recognised.
  const hostName =
    `${member?.first_name ?? ''} ${member?.last_name ?? ''}`.trim() || 'Host'

  const now = new Date().toISOString()

  // The member may already own a hosts row created from the GHL host tag
  // (ensureHostRow runs on every login). Adopt it rather than failing on
  // hosts_member_unique — the venues below are the thing it was missing.
  const { data: existingHost } = await admin
    .from('hosts')
    .select('*')
    .eq('member_id', ctx.memberId)
    .maybeSingle()

  // Suspending a host has to mean something: applying again would otherwise
  // make them active at whatever venues they tick.
  if (existingHost?.status === 'suspended') {
    return NextResponse.json({ error: 'Your host access is suspended. Please contact LinkUp.' }, { status: 403 })
  }

  // Already a host with venues of their own: nothing here to do, and silently
  // replacing their grant would be worse than saying so.
  if (existingHost?.status === 'active' && !existingHost.venues_unrestricted) {
    const venues = await venuesForHost(admin, existingHost.id)
    if (venues.length > 0) {
      return NextResponse.json({ error: 'You are already a host.' }, { status: 409 })
    }
  }

  let host: Host
  if (existingHost) {
    const { data: updated, error: adoptError } = await admin
      .from('hosts')
      .update({
        name: sanitiseText(hostName),
        status: 'active',
        source: 'application',
        // The grant below is now the authority on where they may host, so drop
        // any blanket access the tag-provisioned row was carrying.
        venues_unrestricted: false,
        updated_at: now,
      })
      .eq('id', existingHost.id)
      .select()
      .single()

    if (adoptError || !updated) {
      return NextResponse.json(
        { error: adoptError?.message ?? 'Could not set you up as a host.' },
        { status: 500 },
      )
    }
    host = updated as Host
  } else {
    const { data: created, error: hostError } = await admin
      .from('hosts')
      .insert({
        member_id: ctx.memberId,
        name: sanitiseText(hostName),
        created_by: ctx.userId,
        source: 'application',
      })
      .select()
      .single()

    if (hostError || !created) {
      return NextResponse.json(
        { error: hostError?.message ?? 'Could not set you up as a host.' },
        { status: 500 },
      )
    }
    host = created as Host
  }

  /** Undo the role on a later failure, without revoking one we didn't grant. */
  const rollbackHost = async () => {
    if (!existingHost) {
      await admin.from('hosts').delete().eq('id', host.id)
      return
    }
    await admin
      .from('hosts')
      .update({
        name: existingHost.name,
        status: existingHost.status,
        source: existingHost.source,
        venues_unrestricted: existingHost.venues_unrestricted,
      })
      .eq('id', host.id)
  }

  // Grant the venues. This is the authority on where the host may operate, so
  // producing no rows must not read as success — an empty grant used to mean
  // access to every course.
  const priorVenueIds = existingHost ? (await venuesForHost(admin, host.id)).map(v => v.id) : []
  if (priorVenueIds.length) await admin.from('host_venues').delete().eq('host_id', host.id)

  const { error: venuesError } = await admin
    .from('host_venues')
    .insert(grantedVenueIds.map(course_id => ({ host_id: host.id, course_id })))

  if (venuesError) {
    if (priorVenueIds.length) {
      await admin
        .from('host_venues')
        .insert(priorVenueIds.map(course_id => ({ host_id: host.id, course_id })))
    }
    await rollbackHost()
    return NextResponse.json({ error: venuesError.message }, { status: 500 })
  }

  // Carry the role into GHL. The login gate and the nightly reconcile both work
  // off access tags, so without this an approved host who later loses their
  // golf-membership tag is refused at login while owning a live hosts row.
  if (member?.ghl_contact_id) {
    const tagged = await addTagToContact(member.ghl_contact_id, HOST_ROLE_TAG)
    if (tagged) {
      const currentTags: string[] = member.ghl_tags ?? []
      if (!currentTags.includes(HOST_ROLE_TAG)) {
        await admin
          .from('members')
          .update({ ghl_tags: [...currentTags, HOST_ROLE_TAG] })
          .eq('id', ctx.memberId)
      }
    } else {
      // Non-fatal: the role is the hosts row, not the tag. Logged so the gap is
      // visible rather than silently costing them access later.
      logger.warn('Host created but GHL role tag not applied', {
        action: 'host.become.tag_failed',
        userId: ctx.userId,
        metadata: { host_id: host.id },
      })
    }
  }

  logger.info('Member became a host', {
    action: 'host.become',
    userId: ctx.userId,
    metadata: {
      host_id: host.id,
      adopted_existing_host: !!existingHost,
      venues: grantedVenueIds.length,
    },
  })

  return NextResponse.json(
    {
      host,
      venues: await venuesForHost(admin, host.id),
      // No notification: the member is looking at the screen that did it, and
      // the next thing they see is their own host workspace.
    },
    { status: 201 },
  )
})
