// Reading an email that reached the concierge. Pure, so it's tested.
//
// The concierge (2026-11-29, Greg) answers members who would rather email
// than use the app. Mail to info@linkup.golf stays in Greg's inbox; Google
// Workspace also delivers a copy to the Resend receiving address, and Resend
// posts it to /api/webhooks/resend as `email.received`.
//
// Who asked is the From address, and the answer only ever goes back to it —
// never to a Reply-To. That is what makes a forged From harmless: whoever
// pretends to be a member gets nothing, because the reply lands in the real
// member's inbox.

/** The most of a member's email the concierge reads (quoted history included). */
export const MAX_QUESTION_CHARS = 6000

/** A sender gets at most this many answers in 24 hours. Stops a loop or a prank. */
export const DAILY_REPLY_LIMIT = 15

/** 'Dana Smith <Dana@Example.com>' → 'dana@example.com'; null when there's no address. */
export function senderAddress(from: string | null | undefined): string | null {
  if (!from) return null
  const angled = from.match(/<([^<>\s]+@[^<>\s]+)>/)
  const raw = angled?.[1] ?? from.match(/[^\s<>"',;]+@[^\s<>"',;]+/)?.[0]
  if (!raw) return null
  const address = raw.trim().toLowerCase()
  return /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(address) ? address : null
}

/** 'Dana Smith <dana@example.com>' → 'Dana Smith'; null when only an address. */
export function senderName(from: string | null | undefined): string | null {
  const name = from?.match(/^\s*"?([^"<]+?)"?\s*</)?.[1]?.trim()
  return name || null
}

function header(headers: Record<string, string> | null | undefined, name: string): string {
  if (!headers) return ''
  const key = Object.keys(headers).find(k => k.toLowerCase() === name.toLowerCase())
  return key ? String(headers[key] ?? '') : ''
}

export type IgnoreReason =
  | 'no-sender'
  | 'own-address'
  | 'automated-sender'
  | 'auto-reply'
  | 'bulk'
  | 'routing-secret'

/**
 * Why this email must not be answered, or null when it may be.
 *
 * Mail from a machine is never answered: an out-of-office replying to our
 * reply replying to it is a loop that only the daily limit would stop. And
 * mail from our own sending addresses is ours (the concierge's address, the
 * notifications address). Other linkup.golf people are members like anyone
 * else, which is how Greg tests it.
 *
 * When CONCIERGE_ROUTING_SECRET is set, the Google Workspace routing rule
 * adds `X-LinkUp-Concierge: <secret>` to the copy it delivers, and mail
 * without it is refused — so the receiving address can't be written to
 * directly to make us email members.
 */
export function ignoreReason(params: {
  from: string | null
  headers: Record<string, string> | null
  /** Our own sending addresses: the concierge's and EMAIL_FROM's. */
  ownAddresses: readonly string[]
  routingSecret?: string
}): IgnoreReason | null {
  const { headers } = params
  const secret = params.routingSecret?.trim()
  if (secret && header(headers, 'x-linkup-concierge').trim() !== secret) return 'routing-secret'

  const address = senderAddress(params.from)
  if (!address) return 'no-sender'
  const own = params.ownAddresses.map(a => senderAddress(a)).filter(Boolean)
  if (own.includes(address)) return 'own-address'

  const local = address.split('@')[0] ?? ''
  if (/^(no-?reply|do-?not-?reply|mailer-daemon|postmaster|bounces?|notifications?)([+.-]|$)/.test(local)) {
    return 'automated-sender'
  }

  const autoSubmitted = header(headers, 'auto-submitted').toLowerCase()
  if (autoSubmitted && autoSubmitted !== 'no') return 'auto-reply'
  if (header(headers, 'x-autoreply') || header(headers, 'x-autorespond')) return 'auto-reply'
  if (/^(bulk|list|junk|auto_reply)$/i.test(header(headers, 'precedence').trim())) return 'bulk'
  if (header(headers, 'list-id') || header(headers, 'list-unsubscribe')) return 'bulk'

  return null
}

/** Plain text from an HTML body, for the mail clients that send no text part. */
export function htmlToText(html: string): string {
  return html
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|tr|h[1-6]|blockquote)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim()
}

/**
 * What the member wrote, as text, capped. The quoted history of an earlier
 * exchange is kept on purpose: "And the one after that?" only means
 * something next to the answer it follows.
 */
export function questionText(email: { text?: string | null; html?: string | null }): string {
  const body = (email.text?.trim() || (email.html ? htmlToText(email.html) : '')).replace(/\r\n/g, '\n')
  return body.length > MAX_QUESTION_CHARS ? `${body.slice(0, MAX_QUESTION_CHARS)}\n[…the rest was cut]` : body
}

/** 'Tee time?' → 'Re: Tee time?'; an existing 'Re:' is kept, not doubled. */
export function replySubject(subject: string | null | undefined): string {
  const s = (subject ?? '').trim()
  if (!s) return 'Re: Your question for LinkUp Golf'
  return /^re:/i.test(s) ? s : `Re: ${s}`
}

/** In-Reply-To and References, so the answer threads under the question in the member's inbox. */
export function threadingHeaders(
  messageId: string | null | undefined,
  references: string | null | undefined,
): Record<string, string> {
  const id = messageId?.trim()
  if (!id) return {}
  const ref = id.startsWith('<') ? id : `<${id}>`
  const chain = [references?.trim(), ref].filter(Boolean).join(' ')
  return { 'In-Reply-To': ref, References: chain }
}

export function referencesHeader(headers: Record<string, string> | null | undefined): string {
  return header(headers, 'references')
}
