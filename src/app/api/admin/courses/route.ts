export const dynamic = 'force-dynamic'

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { validateTimezone } from '@/lib/validation'
import { AVIARA_TIMEZONE } from '@/lib/constants'
import {
  DEFAULT_PAYMENT_OPTIONS,
  canTakePayment,
  parsePaymentOptions,
} from '@/lib/bookings/payment-options'
import {
  DEFAULT_MAX_NON_MEMBER_GUESTS,
  MAX_NON_MEMBER_GUESTS_INVALID_MESSAGE,
  parseMaxNonMemberGuests,
} from '@/lib/bookings/guest-policy'
import { activeCourseIds, postAnnouncementToCourses } from '@/lib/announcements/fan-out'
import type { AuthContext } from '@/lib/auth/types'
import type { Course } from '@/types'
import { parseClubRules } from '@/lib/venues/club-rules'
import { parseShortName } from '@/lib/venues/short-name'

function toSlug(name: string) { return name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') }

function isValidUrl(url: string): boolean {
  try {
    const parsed = new URL(url)
    return parsed.protocol === 'https:' || parsed.protocol === 'http:'
  } catch {
    return false
  }
}

export const GET = withAuth(
  async (_req: NextRequest, _ctx: AuthContext) => {
    const admin = createAdminClient()
    const { data, error } = await admin
      .from('courses')
      .select('*, requester:members!requested_by(first_name, last_name)')
      .order('sort_order', { ascending: true, nullsFirst: false })
      .order('name')

    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    return NextResponse.json({ courses: data ?? [] })
  },
  { requireAdmin: true, skipGHLCheck: true }
)

export const POST = withAuth(
  async (req: NextRequest, ctx: AuthContext) => {
    const body = await req.json() as Partial<Course> & { createCalendar?: boolean }

    if (!body.name?.trim()) return NextResponse.json({ error: 'Course name required' }, { status: 400 })
    if (!body.logo_url?.trim()) return NextResponse.json({ error: 'A venue logo is required' }, { status: 400 })

    // Omitted means the default (Pay on App), exactly as the column does.
    const paymentOptions = body.payment_options === undefined
      ? [...DEFAULT_PAYMENT_OPTIONS]
      : parsePaymentOptions(body.payment_options)
    if (!paymentOptions) {
      return NextResponse.json({ error: 'Choose at least one payment option' }, { status: 400 })
    }

    // The options decide whether the link is needed, so they're read first. A
    // pay-at-club venue has no checkout to send anyone to and is saved without
    // one; a Pay on App venue without one would be listed and unpayable.
    const paymentUrl = body.payment_url?.trim() || null
    if (paymentUrl && !isValidUrl(paymentUrl)) {
      return NextResponse.json({ error: 'Payment link must be a valid URL (e.g. https://example.com)' }, { status: 400 })
    }
    if (!canTakePayment({ payment_url: paymentUrl, payment_options: paymentOptions })) {
      return NextResponse.json(
        { error: 'A payment link is required while this venue takes payment on the app' },
        { status: 400 },
      )
    }

    const slug = body.slug?.trim() || toSlug(body.name)
    if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(slug)) {
      return NextResponse.json({ error: 'Slug must be lowercase letters, numbers, and hyphens only' }, { status: 400 })
    }

    if (body.booking_url?.trim() && !isValidUrl(body.booking_url.trim())) {
      return NextResponse.json({ error: 'Website must be a valid URL (e.g. https://example.com)' }, { status: 400 })
    }

    if (body.map_link?.trim() && !isValidUrl(body.map_link.trim())) {
      return NextResponse.json({ error: 'Map link must be a valid URL (e.g. https://maps.google.com/...)' }, { status: 400 })
    }

    if (body.timezone && !validateTimezone(body.timezone, 'timezone').valid) {
      return NextResponse.json({ error: 'Timezone must be a valid IANA timezone (e.g. America/Los_Angeles)' }, { status: 400 })
    }

    const clubRules = parseClubRules(body.booking_rules)
    if (!clubRules.ok) return NextResponse.json({ error: clubRules.error }, { status: 400 })

    const shortName = parseShortName(body.short_name)
    if (!shortName.ok) return NextResponse.json({ error: shortName.error }, { status: 400 })

    // Omitted means the default (one), exactly as the column does.
    const maxNonMembers = body.max_non_member_guests === undefined
      ? DEFAULT_MAX_NON_MEMBER_GUESTS
      : parseMaxNonMemberGuests(body.max_non_member_guests)
    if (maxNonMembers === null) {
      return NextResponse.json({ error: MAX_NON_MEMBER_GUESTS_INVALID_MESSAGE }, { status: 400 })
    }

    const admin = createAdminClient()

    // Slug uniqueness check
    const { data: existing } = await admin.from('courses').select('id').eq('slug', slug).limit(1)
    if (existing?.length) {
      return NextResponse.json({ error: `The slug "${slug}" is already taken. Choose a different one.` }, { status: 409 })
    }

    const ghlCalendarId: string | null = body.ghl_calendar_id?.trim() || null

    // Calendar uniqueness: reject if the selected calendar is already assigned to another course
    if (ghlCalendarId) {
      const { data: calConflict } = await admin
        .from('courses')
        .select('id, name')
        .eq('ghl_calendar_id', ghlCalendarId)
        .limit(1)
      if (calConflict?.length) {
        return NextResponse.json(
          { error: `This GHL calendar is already assigned to "${calConflict[0]?.name ?? 'another course'}". Each course must use a unique calendar.` },
          { status: 409 }
        )
      }
    }

    const requiredTags = body.required_tags ?? []

    const { data, error } = await admin
      .from('courses')
      .insert({
        name: body.name.trim(),
        short_name: shortName.value,
        slug,
        logo_url: body.logo_url.trim(),
        city: body.city ?? '',
        state: body.state ?? '',
        country: body.country ?? 'US',
        address: body.address?.trim() || null,
        phone: body.phone?.trim() || null,
        map_link: body.map_link?.trim() || null,
        access_tag: requiredTags[0] ?? '',
        timezone: body.timezone ?? AVIARA_TIMEZONE,
        active: true,
        ghl_calendar_id: ghlCalendarId,
        description: body.description?.trim() || null,
        cost_per_player: body.cost_per_player ?? null,
        booking_rules: clubRules.value,
        booking_url: body.booking_url?.trim() || null,
        payment_url: paymentUrl,
        payment_options: paymentOptions,
        required_tags: requiredTags,
        max_players_per_day: body.max_players_per_day ?? undefined,
        allow_non_member_guests: body.allow_non_member_guests === true,
        max_non_member_guests: maxNonMembers,
        approval_status: 'active',
        reviewed_by: ctx.userId,
      })
      .select()
      .single()

    if (error) {
      // Concurrent create raced past the pre-checks above and hit a unique
      // constraint (slug or ghl_calendar_id) — surface the same clean 409
      // instead of a raw 500.
      if (error.code === '23505') {
        if (error.message.includes('courses_ghl_calendar_id_unique')) {
          return NextResponse.json(
            { error: 'This GHL calendar is already assigned to another course. Each course must use a unique calendar.' },
            { status: 409 }
          )
        }
        return NextResponse.json({ error: `The slug "${slug}" is already taken. Choose a different one.` }, { status: 409 })
      }
      return NextResponse.json({ error: error.message }, { status: 500 })
    }

    // Let existing members know a new course just went live. The new course
    // itself has no members yet, so it's excluded from the fan-out.
    void activeCourseIds(admin, data.id)
      .then(courseIds => postAnnouncementToCourses(admin, courseIds, {
        type: 'new_course',
        authorId: ctx.userId,
        title: `New course added: ${data.name}`,
        body: `${data.name} is now available for booking. Check it out and get your next round on the books.`,
        metadata: { course_id: data.id },
      }))
      .catch(err => console.error('[courses/create] Announcement post failed (non-fatal):', err))

    return NextResponse.json({ course: data }, { status: 201 })
  },
  { requireAdmin: true, skipGHLCheck: true }
)
