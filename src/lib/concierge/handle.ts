// The email concierge, end to end: an email Resend received → who wrote →
// Claude reads the calendar and the email → the answer goes back by email.
// Server-only; called by /api/webhooks/resend on `email.received`.
//
// Greg (2026-11-29): members who don't like apps email info@linkup.golf with
// a question ("Is there availability on December 17?", "What time is my tee
// time today?", "When is Sam Sailors playing next?") and get an answer by
// email. The concierge only reads the calendar; anything to be done (join,
// cancel, add a guest) is handed to the team with a "we'll take care of it"
// reply. The original stays in the info@ inbox whatever happens.
//
// Settings:
//   ANTHROPIC_API_KEY          unset = concierge off (emails logged, none answered)
//   CONCIERGE_FROM             who answers; default 'LinkUp Golf <info@linkup.golf>'
//   CONCIERGE_STAFF_EMAILS     comma-separated; copied (bcc) on every answer and
//                              told about every handoff and failure
//   CONCIERGE_ROUTING_SECRET   optional; the X-LinkUp-Concierge header value the
//                              Google Workspace routing rule adds

import { createAdminClient } from '@/lib/supabase-server'
import { getReceivedEmail, maskEmail, sendEmail } from '@/lib/email/client'
import { logger } from '@/lib/logger'
import { nameOrEmail } from '@/lib/utils'
import { loadCalendarDigest } from './calendar'
import { askConcierge, conciergeEnabled } from './answer'
import { conciergeUserMessage } from './prompt'
import { conciergeFrom } from './from'
import { matchHostNotesReply, receiveHostNotesReply } from '@/lib/host-notes/store'
import { isHostNotesSubject, referenceIn, replyText } from '@/lib/host-notes/rules'
import { introReferenceIn, isPlayerIntroSubject } from '@/lib/player-introductions/rules'
import { matchIntroReply, receiveIntroReply } from '@/lib/player-introductions/store'
import {
  DAILY_REPLY_LIMIT,
  ignoreReason,
  questionText,
  referencesHeader,
  replySubject,
  senderAddress,
  senderName,
  threadingHeaders,
} from './inbound'

export function staffEmails(): string[] {
  return (process.env.CONCIERGE_STAFF_EMAILS ?? '')
    .split(',')
    .map(s => s.trim())
    .filter(s => s.includes('@'))
}

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

/** A plain-text answer as simple HTML: paragraphs and line breaks, nothing more. */
export function replyHtml(text: string): string {
  const paragraphs = text
    .trim()
    .split(/\n\s*\n/)
    .map(p => `<p style="margin:0 0 14px">${escapeHtml(p).replace(/\n/g, '<br>')}</p>`)
    .join('')
  return `<div style="font-family:Arial,Helvetica,sans-serif;font-size:16px;line-height:1.5;color:#1f2a24">${paragraphs}</div>`
}

export type HandleOutcome =
  | 'duplicate'
  | 'replied'
  | 'handed-off'
  | 'ignored'
  | 'failed'
  | 'host-notes'
  | 'introductions'

interface Envelope {
  email_id: string
  from?: string
  subject?: string
  message_id?: string
}

export async function handleReceivedEmail(envelope: Envelope): Promise<HandleOutcome> {
  const admin = createAdminClient()
  const log = logger.child({ action: 'concierge', metadata: { emailId: envelope.email_id } })
  const fromAddress = senderAddress(envelope.from) ?? '(unknown)'

  // The claim. Resend retries a webhook that was slow or failed; the unique
  // id means the second delivery finds the row and stops, so nobody is
  // answered twice.
  const { data: claimed, error: claimError } = await admin
    .from('concierge_messages')
    .insert({
      resend_email_id: envelope.email_id,
      message_id: envelope.message_id ?? null,
      from_address: fromAddress,
      subject: envelope.subject ?? null,
    })
    .select('id')
    .single()
  if (claimError) {
    if (claimError.code === '23505') return 'duplicate'
    log.error('Concierge could not record the email', { errorMessage: claimError.message })
    throw new Error(claimError.message)
  }
  const rowId = claimed.id as string

  const finish = async (fields: Record<string, unknown>) => {
    const { error } = await admin.from('concierge_messages').update(fields).eq('id', rowId)
    if (error) log.error('Concierge could not update its record', { errorMessage: error.message })
  }

  const email = await getReceivedEmail(envelope.email_id)
  if (!email) {
    await finish({ status: 'failed', reason: 'could not fetch the email from Resend' })
    return 'failed'
  }

  // A host's reply about the people they played with is private to the owner:
  // it's never copied into this table, answered, or shown to staff. So is a
  // player's about introductions, of which only the introductions are kept.
  const fullText = replyText(email)
  const hostNotes = referenceIn(fullText) !== null || isHostNotesSubject(email.subject)

  const question = questionText(email)
  const introductions = !hostNotes && (introReferenceIn(fullText) !== null || isPlayerIntroSubject(email.subject))
  if (!hostNotes && !introductions) await finish({ question })

  const ignored = ignoreReason({
    from: email.from,
    headers: email.headers,
    ownAddresses: [conciergeFrom(), process.env.EMAIL_FROM ?? ''],
    routingSecret: process.env.CONCIERGE_ROUTING_SECRET,
  })
  if (ignored) {
    await finish({ status: 'ignored', reason: ignored })
    log.info('Concierge ignored an email', { metadata: { reason: ignored, from: maskEmail(fromAddress) } })
    return 'ignored'
  }

  const address = senderAddress(email.from) as string

  if (introductions) {
    try {
      const requestId = await matchIntroReply(admin, { body: fullText, from: address })
      if (!requestId) {
        await finish({ status: 'ignored', reason: 'introductions: no matching round' })
        return 'ignored'
      }
      await receiveIntroReply(admin, { requestId, emailId: envelope.email_id, body: fullText })
      await finish({ status: 'ignored', reason: 'introductions' })
      return 'introductions'
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      log.error('Introductions reply could not be saved', { errorMessage: reason })
      await finish({ status: 'failed', reason: `introductions: ${reason}` })
      return 'failed'
    }
  }

  if (hostNotes) {
    try {
      const match = await matchHostNotesReply(admin, { subject: email.subject, body: fullText, from: address })
      if (!match?.requestId) {
        await finish({ status: 'ignored', reason: 'host notes: no matching round' })
        return 'ignored'
      }
      await receiveHostNotesReply(admin, { requestId: match.requestId, emailId: envelope.email_id, from: address, body: fullText })
      await finish({ status: 'ignored', reason: 'host notes' })
      return 'host-notes'
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err)
      log.error('Host notes reply could not be saved', { errorMessage: reason })
      await finish({ status: 'failed', reason: `host notes: ${reason}` })
      return 'failed'
    }
  }

  // Only members are answered. Someone we don't know is left to Greg, who has
  // the email in the info@ inbox already.
  const { data: members } = await admin
    .from('members')
    .select('id, first_name, last_name, email')
    .ilike('email', address.replace(/[\\%_]/g, c => `\\${c}`))
    .limit(1)
  const member = members?.[0] as { id: string; first_name: string | null; last_name: string | null; email: string } | undefined
  if (!member) {
    await finish({ status: 'ignored', reason: 'not a member' })
    return 'ignored'
  }
  await finish({ member_id: member.id })

  const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString()
  const { count } = await admin
    .from('concierge_messages')
    .select('id', { count: 'exact', head: true })
    .eq('from_address', address)
    .in('status', ['replied', 'needs_human'])
    .gte('created_at', since)
  if ((count ?? 0) >= DAILY_REPLY_LIMIT) {
    await finish({ status: 'ignored', reason: 'daily limit' })
    return 'ignored'
  }

  const staff = staffEmails()
  const tellStaff = async (subject: string, lines: string[]) => {
    if (staff.length === 0) return
    const body = [
      ...lines,
      '',
      `From: ${email.from}`,
      `Subject: ${email.subject || '(no subject)'}`,
      '',
      question || '(empty)',
    ].join('\n')
    await sendEmail({
      to: staff,
      from: conciergeFrom(),
      subject,
      text: body,
      html: `<pre style="font-family:Arial,Helvetica,sans-serif;white-space:pre-wrap">${escapeHtml(body)}</pre>`,
    })
  }

  if (!conciergeEnabled()) {
    await finish({ status: 'failed', reason: 'ANTHROPIC_API_KEY not set' })
    return 'failed'
  }

  const memberName = nameOrEmail(`${member.first_name ?? ''} ${member.last_name ?? ''}`, member.email) || address

  let digest: string
  try {
    digest = await loadCalendarDigest(admin, { id: member.id, name: memberName })
  } catch (err) {
    const reason = `calendar unreadable: ${err instanceof Error ? err.message : String(err)}`
    await finish({ status: 'failed', reason })
    await tellStaff(`Concierge couldn't answer ${memberName}`, [`The concierge couldn't read the calendar, so this email was not answered. Please reply to the member yourself.`])
    return 'failed'
  }

  const result = await askConcierge(
    conciergeUserMessage({ digest, senderName: senderName(email.from) ?? memberName, subject: email.subject, question }),
  )
  if (!result.ok) {
    await finish({ status: 'failed', reason: result.reason })
    await tellStaff(`Concierge couldn't answer ${memberName}`, [`The concierge couldn't answer this email (${result.reason}). Please reply to the member yourself.`])
    log.warn('Concierge could not answer', { metadata: { reason: result.reason } })
    return 'failed'
  }

  const { decision } = result
  if (decision.action === 'no_reply') {
    await finish({ status: 'ignored', reason: 'nothing to answer' })
    return 'ignored'
  }

  const sent = await sendEmail({
    to: [address],
    from: conciergeFrom(),
    bcc: staff,
    subject: replySubject(email.subject),
    text: decision.reply,
    html: replyHtml(decision.reply),
    headers: threadingHeaders(email.message_id, referencesHeader(email.headers)),
  })
  if (sent.sent === 0) {
    await finish({ status: 'failed', reason: sent.skipped ? 'email is off (RESEND_API_KEY)' : 'reply rejected by Resend', reply: decision.reply })
    await tellStaff(`Concierge couldn't answer ${memberName}`, [`The concierge wrote an answer but it could not be sent. Please reply to the member yourself.`, '', 'What it would have said:', decision.reply])
    return 'failed'
  }

  if (decision.action === 'handoff') {
    await finish({ status: 'needs_human', reason: decision.note_for_staff || 'handed off', reply: decision.reply, replied_at: new Date().toISOString() })
    await tellStaff(`Concierge: ${memberName} needs you`, [
      decision.note_for_staff || 'The member asked for something the concierge cannot do.',
      '',
      `${memberName} was told the team will take care of it.`,
    ])
    return 'handed-off'
  }

  await finish({ status: 'replied', reply: decision.reply, replied_at: new Date().toISOString() })
  log.info('Concierge answered', { metadata: { from: maskEmail(address) } })
  return 'replied'
}
