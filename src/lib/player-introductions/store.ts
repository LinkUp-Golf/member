// The players' introductions email: sending it, reading replies, and the one
// reminder a week later. Server-only. Rules in ./rules; the tables in
// 20261231000003_player_introductions.sql.

import { randomBytes } from 'crypto'
import type { createAdminClient } from '@/lib/supabase-server'
import { OWNER_EMAIL } from '@/lib/auth/owner'
import { conciergeFrom } from '@/lib/concierge/from'
import { sendEmail } from '@/lib/email/client'
import { absoluteUrl, listUnsubscribeHeaders, unsubscribeUrl } from '@/lib/email/send'
import { filterSuppressed } from '@/lib/email/suppression'
import { escapeHtml } from '@/lib/email/template'
import { personName } from '@/lib/events/contact-list'
import { askJson } from '@/lib/host-notes/ask'
import { MAX_ATTEMPTS, MAX_REPLY_CHARS, sortUserMessage, type NotePlayer } from '@/lib/host-notes/rules'
import { writesToHosts } from '@/lib/host-notes/store'
import { logger } from '@/lib/logger'
import {
  INTRO_SCHEMA,
  INTRO_SYSTEM_PROMPT,
  PLAYER_INTRO_SUBJECT,
  PLAYER_REMINDER_SUBJECT,
  introReferenceIn,
  parseIntroReply,
  peopleToAskAbout,
  playerIntroEmail,
  playerReminderEmail,
  reminderDue,
} from './rules'

type Admin = ReturnType<typeof createAdminClient>

/** A reply without its reference is matched to an email this recent. */
const MATCH_DAYS = 21

const introStopUrl = (token: string) => absoluteUrl(`/api/email/introductions?t=${token}`)

/** Stops or restarts these emails for whoever the token's email went to. False when it's nobody's. */
export async function setIntroOptOut(admin: Admin, token: string, optedOut: boolean): Promise<boolean> {
  if (!/^[a-z0-9]{16}$/.test(token)) return false
  const { data: request, error } = await admin.from('player_intro_requests').select('member_id').eq('token', token).maybeSingle()
  if (error) throw new Error(error.message)
  if (!request) return false
  const optOuts = admin.from('player_intro_opt_outs')
  const { error: saveError } = optedOut
    ? await optOuts.upsert({ member_id: request.member_id }, { onConflict: 'member_id', ignoreDuplicates: true })
    : await optOuts.delete().eq('member_id', request.member_id as string)
  if (saveError) throw new Error(saveError.message)
  return true
}

/** To the member; off production, to the owner alone, marked [Test]. False when it didn't go. */
async function mail(
  address: string | null | undefined,
  subject: string,
  token: string,
  build: (links: { stopUrl: string; unsubscribeUrl: string }) => { html: string; text: string },
): Promise<'sent' | 'failed' | 'no address'> {
  const { allowed } = await filterSuppressed(address ? [address] : [])
  const to = writesToHosts() ? allowed[0] : OWNER_EMAIL
  if (!to) return 'no address'
  const stopUrl = introStopUrl(token)
  const result = await sendEmail({
    to: [to],
    from: conciergeFrom(),
    replyTo: [conciergeFrom()],
    subject: writesToHosts() ? subject : `[Test] ${subject}`,
    ...build({ stopUrl, unsubscribeUrl: unsubscribeUrl(to) }),
    // A mail app's own unsubscribe button stops these, not everything.
    headers: listUnsubscribeHeaders(stopUrl),
  })
  return result.sent > 0 ? 'sent' : 'failed'
}

/**
 * Asks everyone who played a venue-day, the hosts apart (their own email asks
 * about introductions). A member left off the contact list is neither named nor
 * asked. Returns what happened, for the cron's report.
 */
export async function askPlayersForIntroductions(
  admin: Admin,
  round: { courseId: string; date: string; hostIds: readonly string[]; players: readonly NotePlayer[] },
  dry: boolean,
): Promise<{ player: string; people: number; result: string }[]> {
  const ids = round.players.map(p => p.member_id).filter((id): id is string => !!id)
  if (ids.length === 0) return []
  const [{ data: members, error }, { data: earlier, error: earlierError }, { data: optOuts, error: optOutError }] = await Promise.all([
    admin.from('members').select('id, first_name, email').in('id', ids).eq('contact_list_excluded', false),
    admin.from('player_intro_requests').select('member_id, course_id, event_date, people').in('member_id', ids),
    admin.from('player_intro_opt_outs').select('member_id').in('member_id', ids),
  ])
  // Unreadable is not "nobody", nor "nobody opted out": leave it to the next run.
  if (error || earlierError || optOutError) {
    logger.error('Players could not be read for the introductions email', {
      action: 'player_introductions.ask',
      errorMessage: (error ?? earlierError ?? optOutError)?.message,
    })
    return []
  }
  const optedOut = new Set((optOuts ?? []).map(o => o.member_id as string))
  const memberById = new Map((members ?? []).map(m => [m.id as string, m]))
  const named = round.players.filter(p => !p.member_id || memberById.has(p.member_id))

  const report: { player: string; people: number; result: string }[] = []
  for (const player of named) {
    const member = player.member_id ? memberById.get(player.member_id) : undefined
    if (!member || round.hostIds.includes(member.id as string) || optedOut.has(member.id as string)) continue
    const mine = (earlier ?? []).filter(r => r.member_id === member.id)
    if (mine.some(r => r.course_id === round.courseId && r.event_date === round.date)) continue
    const people = peopleToAskAbout(member.id as string, named, mine.flatMap(r => r.people as NotePlayer[]))
    const add = (result: string) => report.push({ player: player.name, people: people.length, result })
    if (people.length === 0) { add('nobody new'); continue }
    if (dry) { add('would send'); continue }

    // The claim: one per player per venue-day, whatever runs overlap.
    const token = randomBytes(8).toString('hex')
    const { data: claimed, error: claimError } = await admin
      .from('player_intro_requests')
      .insert({ token, course_id: round.courseId, event_date: round.date, member_id: member.id, people })
      .select('id')
      .single()
    if (claimError) {
      if (claimError.code !== '23505') {
        logger.error('Introductions email could not be recorded', { action: 'player_introductions.ask', errorMessage: claimError.message })
        add('failed')
      }
      continue
    }
    const sent = await mail(member.email as string | null, PLAYER_INTRO_SUBJECT, token, links =>
      playerIntroEmail({ firstName: personName(member.first_name as string | null), people, token, ...links }),
    )
    if (sent === 'failed') await admin.from('player_intro_requests').delete().eq('id', claimed.id as string)
    add(sent)
  }
  return report
}

/** The request a reply answers, by its reference, else the sender's latest. */
export async function matchIntroReply(admin: Admin, email: { body: string; from: string }): Promise<string | null> {
  const token = introReferenceIn(email.body)
  if (token) {
    const { data, error } = await admin.from('player_intro_requests').select('id').eq('token', token).maybeSingle()
    if (error) throw new Error(error.message)
    return (data?.id as string) ?? null
  }
  const { data: member } = await admin
    .from('members')
    .select('id')
    .ilike('email', email.from.replace(/[\\%_]/g, c => `\\${c}`))
    .limit(1)
    .maybeSingle()
  if (!member) return null
  const { data } = await admin
    .from('player_intro_requests')
    .select('id')
    .eq('member_id', member.id as string)
    .gte('created_at', new Date(Date.now() - MATCH_DAYS * 864e5).toISOString())
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle()
  return (data?.id as string) ?? null
}

export async function receiveIntroReply(
  admin: Admin,
  input: { requestId: string; emailId: string; body: string },
): Promise<void> {
  const { data, error } = await admin
    .from('player_intro_replies')
    .insert({ request_id: input.requestId, resend_email_id: input.emailId, body: input.body.slice(0, MAX_REPLY_CHARS) })
    .select('id')
    .single()
  if (error) throw new Error(error.message)
  await readIntroReply(admin, data.id as string)
}

/** Reads one saved reply, keeps its introductions and clears the rest. Safe to call twice. */
export async function readIntroReply(admin: Admin, replyId: string): Promise<void> {
  const { data: reply } = await admin
    .from('player_intro_replies')
    .select('id, body, status, attempts, request:player_intro_requests(id, token, people, first_introduced_at, reminded_at, member:members(first_name, last_name))')
    .eq('id', replyId)
    .maybeSingle()
  if (!reply || reply.status !== 'pending' || !reply.body) return
  type Name = { first_name: string | null; last_name: string | null }
  type Request = { id: string; token: string; people: NotePlayer[]; first_introduced_at: string | null; reminded_at: string | null; member: Name | Name[] | null }
  const request = (Array.isArray(reply.request) ? reply.request[0] : reply.request) as unknown as Request | undefined
  if (!request) return

  const attempts = (reply.attempts as number) + 1
  const { data: claimed } = await admin
    .from('player_intro_replies')
    .update({ attempts, last_attempt_at: new Date().toISOString() })
    .eq('id', replyId)
    .eq('status', 'pending')
    .eq('attempts', attempts - 1)
    .select('id')
  if (!claimed?.length) return

  const body = reply.body as string
  const answer = await askJson(INTRO_SYSTEM_PROMPT, sortUserMessage(request.people, body), INTRO_SCHEMA)
  const read = answer.ok ? parseIntroReply(answer.text, request.people, body) : null
  const member = Array.isArray(request.member) ? request.member[0] : request.member
  const name = `${member?.first_name ?? ''} ${member?.last_name ?? ''}`.trim() || 'A member'

  if (!read) {
    logger.warn('Introductions reply could not be read', {
      action: 'player_introductions.read',
      metadata: { replyId, attempts, reason: answer.ok ? 'unreadable answer' : answer.reason },
    })
    if (attempts < MAX_ATTEMPTS) return
    await admin.from('player_intro_replies').update({ status: 'failed', body: null }).eq('id', replyId)
    await tellOwner(`${name} replied to the introductions email and the app couldn't read it, so they won't get a reminder.`)
    return
  }

  // After the one reminder there's nothing left to keep them for.
  if (read.introductions.length > 0 && !request.reminded_at) {
    const { error } = await admin.from('player_introductions').upsert(
      read.introductions.map((i, position) => ({
        request_id: request.id, reply_id: replyId, position, person_name: i.person, body: i.text,
      })),
      { onConflict: 'reply_id,position', ignoreDuplicates: true },
    )
    if (error) return // still pending: the cron tries again
    await admin
      .from('player_intro_requests')
      .update({ first_introduced_at: new Date().toISOString() })
      .eq('id', request.id)
      .is('first_introduced_at', null)
  }
  const { error } = await admin.from('player_intro_replies').update({ status: 'done', body: null }).eq('id', replyId)
  if (error) throw new Error(error.message)
  if (read.messageForTeam) await tellOwner(`${name} replied to the introductions email with a question or request for LinkUp.`, `If they asked to stop these emails, this link does it as soon as you open it: ${introStopUrl(request.token)}`)
}

/** Without what they wrote: that's in the info@ inbox, and isn't kept here. */
async function tellOwner(line: string, extra?: string): Promise<void> {
  const more = 'Their email is in the info@ inbox. Please answer it from there.'
  await sendEmail({
    to: [OWNER_EMAIL],
    subject: 'A member’s reply needs you',
    text: [line, more, ...(extra ? [extra] : [])].join('\n\n'),
    html: `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5"><p>${escapeHtml(line)}</p><p>${more}</p>${extra ? `<p>${escapeHtml(extra)}</p>` : ''}</div>`,
  })
}

/** The one reminder, a week after a member named introductions. They're deleted once it has gone. */
export async function sendIntroReminders(admin: Admin, timezone: string, now: Date): Promise<number> {
  const { data, error } = await admin
    .from('player_intro_requests')
    .select('id, token, member_id, first_introduced_at, member:members(first_name, email), introductions:player_introductions(person_name, body, created_at, position)')
    .is('reminded_at', null)
    .not('first_introduced_at', 'is', null)
    .order('first_introduced_at')
    .limit(50)
  if (error) {
    logger.error('Introduction reminders could not be read', { action: 'player_introductions.remind', errorMessage: error.message })
    return 0
  }
  let sent = 0
  for (const r of data ?? []) {
    if (!reminderDue(r.first_introduced_at as string, timezone, now)) continue
    const { data: claimed } = await admin
      .from('player_intro_requests')
      .update({ reminded_at: now.toISOString() })
      .eq('id', r.id as string)
      .is('reminded_at', null)
      .select('id')
    if (!claimed?.length) continue
    type Person = { first_name: string | null; email: string | null }
    const member = (Array.isArray(r.member) ? r.member[0] : r.member) as unknown as Person | null
    const introductions = [...(r.introductions as { person_name: string; body: string; created_at: string; position: number }[])]
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.position - b.position)
      .map(i => ({ person: i.person_name, text: i.body }))
    const { data: optOut, error: optOutError } = await admin.from('player_intro_opt_outs').select('member_id').eq('member_id', r.member_id as string).maybeSingle()
    const result = optOutError
      ? 'failed'
      : optOut || introductions.length === 0
      ? 'no address'
      : await mail(member?.email, PLAYER_REMINDER_SUBJECT, r.token as string, links =>
          playerReminderEmail({ firstName: personName(member?.first_name), introductions, token: r.token as string, ...links }),
        )
    if (result === 'failed') {
      await admin.from('player_intro_requests').update({ reminded_at: null }).eq('id', r.id as string)
      continue
    }
    if (result === 'sent') sent++
    await admin.from('player_introductions').delete().eq('request_id', r.id as string)
  }
  return sent
}
