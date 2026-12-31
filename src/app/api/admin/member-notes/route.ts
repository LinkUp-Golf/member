export const dynamic = 'force-dynamic'

// What hosts wrote about the people they played with. The owner's alone:
// withOwnerAuth answers everyone else, other admins included, with 404.
//
// GET  /api/admin/member-notes?member=<id>  → { notes }          one member's
// GET  /api/admin/member-notes              → { notes, replies } newest first
//   Both also carry `introductions`: who hosts said a member should meet.
// POST /api/admin/member-notes { reply_id, player, body, kind? }
//   Places words from a reply by hand; `player` is their place in the round's
//   list. With a `kind` it's an introduction, without one a note.

import { NextResponse, type NextRequest } from 'next/server'
import { withOwnerAuth } from '@/lib/auth/with-owner'
import { createAdminClient } from '@/lib/supabase-server'
import { memberNames } from '@/lib/events/manage'
import { MAX_REPLY_CHARS, isIntroKind, type NotePlayer } from '@/lib/host-notes/rules'

const UUID = /^[0-9a-f-]{36}$/i
const LIMIT = 500

type One<T> = T | T[] | null
const one = <T,>(v: One<T>): T | null => (Array.isArray(v) ? v[0] ?? null : v)

export const GET = withOwnerAuth(async (req: NextRequest) => {
  const admin = createAdminClient()
  const member = req.nextUrl.searchParams.get('member')
  if (member !== null && !UUID.test(member)) return NextResponse.json({ error: 'Invalid member' }, { status: 400 })

  let query = admin
    .from('member_notes')
    .select('id, member_id, person_name, author_member_id, round_date, body, reply_id, course:courses(name)')
    .order('round_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(LIMIT)
  if (member) query = query.eq('member_id', member)
  const { data: notes, error } = await query
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  let introQuery = admin
    .from('member_introductions')
    .select('id, member_id, person_name, who, kind, status, author_member_id, round_date, body, course:courses(name)')
    .order('round_date', { ascending: false })
    .order('created_at', { ascending: false })
    .limit(LIMIT)
  if (member) introQuery = introQuery.eq('member_id', member)
  const { data: introductions, error: introError } = await introQuery
  if (introError) return NextResponse.json({ error: introError.message }, { status: 500 })

  const { data: replies, error: replyError } = member
    ? { data: [], error: null }
    : await admin
        .from('host_note_replies')
        .select('id, body, status, reason, unsorted, not_there, created_at, request:host_note_requests(event_date, host_member_id, players, course:courses(name))')
        .order('created_at', { ascending: false })
        .limit(100)
  if (replyError) return NextResponse.json({ error: replyError.message }, { status: 500 })

  type Request = { event_date: string; host_member_id: string; players: NotePlayer[]; course: One<{ name: string }> }
  const requestOf = (r: { request: unknown }) => one(r.request as One<Request>)
  const ids = [
    ...[...(notes ?? []), ...(introductions ?? [])].map(n => n.author_member_id as string | null),
    ...(replies ?? []).map(r => requestOf(r)?.host_member_id ?? null),
  ].filter((id): id is string => !!id)
  const names = await memberNames(admin, [...new Set(ids)])

  const shared = (n: NonNullable<typeof notes>[number] | NonNullable<typeof introductions>[number]) => ({
    id: n.id,
    member_id: n.member_id,
    person: n.person_name,
    author: names.get(n.author_member_id as string) ?? '',
    venue: one(n.course as One<{ name: string }>)?.name ?? '',
    date: n.round_date,
    body: n.body,
  })

  return NextResponse.json({
    notes: (notes ?? []).map(shared),
    introductions: (introductions ?? []).map(i => ({ ...shared(i), who: i.who, kind: i.kind, status: i.status })),
    replies: (replies ?? []).map(r => {
      const q = requestOf(r)
      return {
        id: r.id,
        status: r.status,
        body: r.body,
        unsorted: r.unsorted,
        not_there: r.not_there,
        host: names.get(q?.host_member_id ?? '') ?? '',
        venue: one(q?.course ?? null)?.name ?? '',
        date: q?.event_date ?? '',
        players: (q?.players ?? []).map(p => p.name),
      }
    }),
  })
})

export const POST = withOwnerAuth(async (req: NextRequest) => {
  const input = (await req.json().catch(() => null)) as { reply_id?: unknown; player?: unknown; body?: unknown; kind?: unknown } | null
  const body = typeof input?.body === 'string' ? input.body.trim() : ''
  if (typeof input?.reply_id !== 'string' || !UUID.test(input.reply_id) || typeof input.player !== 'number') {
    return NextResponse.json({ error: 'Pick who the note is about.' }, { status: 400 })
  }
  if (!body || body.length > MAX_REPLY_CHARS) return NextResponse.json({ error: 'Write the note first.' }, { status: 400 })

  const admin = createAdminClient()
  const { data: reply, error: readError } = await admin
    .from('host_note_replies')
    .select('id, request:host_note_requests(course_id, event_date, host_member_id, players)')
    .eq('id', input.reply_id)
    .maybeSingle()
  if (readError) return NextResponse.json({ error: readError.message }, { status: 500 })
  const request = one(
    (reply?.request ?? null) as One<{ course_id: string; event_date: string; host_member_id: string; players: NotePlayer[] }>,
  )
  const player = request?.players[input.player]
  if (!request || !player) return NextResponse.json({ error: 'That person isn’t on this round.' }, { status: 404 })

  const row = {
    member_id: player.member_id,
    person_name: player.name,
    author_member_id: request.host_member_id,
    course_id: request.course_id,
    round_date: request.event_date,
    body,
    reply_id: input.reply_id,
  }
  const { error } = isIntroKind(input.kind)
    ? await admin.from('member_introductions').insert({ ...row, kind: input.kind })
    : await admin.from('member_notes').insert(row)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ ok: true })
})
