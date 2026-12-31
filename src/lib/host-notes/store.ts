// Host notes: finding the round a reply is about, saving the reply, sorting it
// into notes, and telling the owner when something needs them. Server-only.
// Rules in ./rules; the tables in 20261231000001_member_notes.sql.

import type { createAdminClient } from '@/lib/supabase-server'
import { OWNER_EMAIL, isOwnerEmail } from '@/lib/auth/owner'
import { conciergeFrom } from '@/lib/concierge/from'
import { sendEmail } from '@/lib/email/client'
import { absoluteUrl, listUnsubscribeHeaders, unsubscribeUrl } from '@/lib/email/send'
import { filterSuppressed } from '@/lib/email/suppression'
import { escapeHtml } from '@/lib/email/template'
import { personName } from '@/lib/events/contact-list'
import { logger } from '@/lib/logger'
import { PRODUCTION_APP_URL } from '@/lib/venues/slot-release-notice'
import { sortReply } from './ask'
import {
  MAX_ATTEMPTS,
  MAX_REPLY_CHARS,
  THANK_YOU_SUBJECT,
  isHostNotesSubject,
  referenceIn,
  thankYouEmail,
  type Kept,
  type NotePlayer,
} from './rules'

type Admin = ReturnType<typeof createAdminClient>

interface RequestRow {
  id: string
  token: string
  course_id: string
  event_date: string
  host_member_id: string
  players: NotePlayer[]
}

/** Only production writes to hosts and players; anywhere else their mail goes to the owner. */
export const writesToHosts = (): boolean =>
  (process.env.NEXT_PUBLIC_APP_URL ?? '').replace(/\/+$/, '') === PRODUCTION_APP_URL

/** A reply without its reference is matched to an email this recent. */
const MATCH_DAYS = 14

/** The request a reply answers; null when the email isn't a host-notes reply. */
export type ReplyMatch = { requestId: string | null }

/**
 * Whether an incoming email is a reply to a host-notes email, and to which.
 * By the reference in the quoted text; failing that, by the subject and the
 * sender's latest one. `requestId` null means it is one but can't be placed.
 */
export async function matchHostNotesReply(
  admin: Admin,
  email: { subject: string | null | undefined; body: string; from: string | null },
): Promise<ReplyMatch | null> {
  const token = referenceIn(email.body)
  if (token) {
    const { data, error } = await admin.from('host_note_requests').select('id').eq('token', token).maybeSingle()
    if (error) throw new Error(error.message)
    return { requestId: (data?.id as string) ?? null }
  }
  if (!isHostNotesSubject(email.subject)) return null
  if (!email.from) return { requestId: null }
  const { data: member } = await admin
    .from('members')
    .select('id')
    .ilike('email', email.from.replace(/[\\%_]/g, c => `\\${c}`))
    .limit(1)
    .maybeSingle()
  if (!member) return { requestId: null }
  const { data } = await admin
    .from('host_note_requests')
    .select('id')
    .eq('host_member_id', member.id as string)
    .gte('created_at', new Date(Date.now() - MATCH_DAYS * 864e5).toISOString())
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  return { requestId: (data?.id as string) ?? null }
}

/** Keeps the reply as written, then sorts it. A failed sort is retried by the cron. */
export async function receiveHostNotesReply(
  admin: Admin,
  input: { requestId: string; emailId: string; from: string; body: string },
): Promise<void> {
  const { data, error } = await admin
    .from('host_note_replies')
    .insert({
      request_id: input.requestId,
      resend_email_id: input.emailId,
      from_address: input.from,
      body: input.body.slice(0, MAX_REPLY_CHARS),
    })
    .select('id')
    .single()
  if (error) throw new Error(error.message)
  await sortSavedReply(admin, data.id as string)
}

/** Sorts one saved reply. Safe to call twice: each try is claimed first. */
export async function sortSavedReply(admin: Admin, replyId: string): Promise<'sorted' | 'review' | 'pending'> {
  const { data: reply } = await admin
    .from('host_note_replies')
    .select('id, body, status, attempts, request:host_note_requests(id, token, course_id, event_date, host_member_id, players)')
    .eq('id', replyId)
    .maybeSingle()
  if (!reply || reply.status !== 'pending') return 'sorted'
  const request = (Array.isArray(reply.request) ? reply.request[0] : reply.request) as
    | RequestRow
    | undefined
  if (!request) return 'pending'

  const attempts = (reply.attempts as number) + 1
  const { data: claimed } = await admin
    .from('host_note_replies')
    .update({ attempts, last_attempt_at: new Date().toISOString() })
    .eq('id', replyId)
    .eq('status', 'pending')
    .eq('attempts', attempts - 1)
    .select('id')
  if (!claimed?.length) return 'pending'

  const finish = async (fields: Record<string, unknown>) => {
    const { error } = await admin.from('host_note_replies').update(fields).eq('id', replyId)
    if (error) throw new Error(error.message)
  }

  // What earlier replies about this round already gave: this one may quote it.
  const { data: others, error: othersError } = await admin
    .from('host_note_replies')
    .select('id, notes:member_notes(person_name, body), introductions:member_introductions(person_name, body)')
    .eq('request_id', request.id)
    .neq('id', replyId)
  if (othersError) {
    await finish({ reason: othersError.message })
    return 'pending'
  }
  type Row = { person_name: string; body: string }
  const kept: Kept[] = (others ?? [])
    .flatMap(o => [...(o.notes as Row[]), ...(o.introductions as Row[])])
    .map(k => ({ index: request.players.findIndex(p => p.name === k.person_name), text: k.body }))

  const result = await sortReply(request.players, reply.body as string, kept)
  if (!result.ok) {
    logger.warn('Host notes could not be sorted', { action: 'host_notes.sort', metadata: { replyId, attempts, reason: result.reason } })
    const gaveUp = attempts >= MAX_ATTEMPTS
    await finish({ reason: result.reason, ...(gaveUp ? { status: 'review' } : {}) })
    if (!gaveUp) return 'pending'
    await tellOwner(admin, request, ["The app couldn't sort a host's notes by player. Please place them yourself."], toReply(replyId))
    return 'review'
  }

  const { notes, introductions, unsorted, notThere } = result.sorted
  const about = (index: number) => ({
    member_id: request.players[index]?.member_id ?? null,
    person_name: request.players[index]?.name ?? '',
    author_member_id: request.host_member_id,
    course_id: request.course_id,
    round_date: request.event_date,
    reply_id: replyId,
  })
  if (notes.length > 0) {
    const { error } = await admin.from('member_notes').upsert(
      notes.map(n => ({ ...about(n.index), body: n.text, player_index: n.index })),
      { onConflict: 'reply_id,player_index', ignoreDuplicates: true },
    )
    if (error) {
      await finish({ reason: error.message })
      return 'pending'
    }
  }

  if (introductions.length > 0) {
    const { error } = await admin.from('member_introductions').upsert(
      introductions.map((i, position) => ({ ...about(i.index), body: i.text, who: i.who, kind: i.kind, position })),
      { onConflict: 'reply_id,position', ignoreDuplicates: true },
    )
    if (error) {
      await finish({ reason: error.message })
      return 'pending'
    }
  }

  const absent = notThere.map(i => request.players[i]?.name ?? '').filter(Boolean)
  const review = unsorted.length > 0
  await finish({ status: review ? 'review' : 'sorted', unsorted, not_there: absent, reason: null })

  const { data: host } = await admin.from('members').select('first_name, email').eq('id', request.host_member_id).maybeSingle()

  // Once per round, for the first reply that said something.
  if (kept.length === 0 && notes.length + introductions.length > 0) {
    const { allowed } = await filterSuppressed(host?.email ? [host.email as string] : [])
    const to = writesToHosts() ? allowed[0] : OWNER_EMAIL
    if (to) {
      const unsubscribe = unsubscribeUrl(to)
      await sendEmail({
        to: [to],
        from: conciergeFrom(),
        replyTo: [conciergeFrom()],
        subject: writesToHosts() ? THANK_YOU_SUBJECT : `[Test] ${THANK_YOU_SUBJECT}`,
        ...thankYouEmail({
          hostFirstName: personName(host?.first_name as string | null),
          introductions: introductions.map(i => ({ person: request.players[i.index]?.name ?? '', text: i.text })),
          token: request.token,
          unsubscribeUrl: unsubscribe,
        }),
        headers: listUnsubscribeHeaders(unsubscribe),
      })
    }
  }

  const lines: string[] = []
  if (absent.length > 0) {
    lines.push(
      `The host says these people didn't play: ${absent.join(', ')}. To keep them off the contact list, remove them from the event's Players list (Admin > Calendar) before 9 AM the day after the round.`,
    )
  }
  // The owner's own suggestions are no news to them.
  if (!isOwnerEmail(host?.email as string | undefined)) {
    if (introductions.some(i => i.kind === 'host_lead')) lines.push('The host suggested somebody who could host for LinkUp.')
    if (introductions.some(i => i.kind === 'member_lead')) lines.push('The host suggested somebody who could join LinkUp.')
  }
  if (review) lines.push("Part of the host's reply couldn't be matched to a player. Please place it yourself.")
  // Straight to what needs them: the reply, or the follow-up list for a lead alone.
  if (lines.length > 0) {
    const link = review || absent.length > 0 ? toReply(replyId) : { label: 'See the introductions', path: '/admin/member-notes?show=introductions' }
    await tellOwner(admin, request, lines, link)
  }
  return review ? 'review' : 'sorted'
}

const toReply = (id: string) => ({ label: "Go to the host's reply", path: `/admin/member-notes?reply=${id}` })

/** To the owner alone, and without the notes themselves. */
async function tellOwner(
  admin: Admin,
  request: { course_id: string; event_date: string },
  lines: string[],
  link: { label: string; path: string },
): Promise<void> {
  const { data: course } = await admin.from('courses').select('name').eq('id', request.course_id).maybeSingle()
  const url = absoluteUrl(link.path)
  const all = [`Round: ${(course?.name as string) ?? 'LinkUp Golf'}, ${request.event_date}`, ...lines]
  await sendEmail({
    to: [OWNER_EMAIL],
    subject: 'Host notes need a look',
    text: [...all, `${link.label}: ${url}`].join('\n\n'),
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5">${all
      .map(l => `<p>${escapeHtml(l)}</p>`)
      .join('')}<p><a href="${escapeHtml(url)}" style="display:inline-block;background:#002669;color:#ffffff;text-decoration:none;font-weight:bold;padding:12px 20px;border-radius:10px">${escapeHtml(link.label)}</a></p></div>`,
  })
}
