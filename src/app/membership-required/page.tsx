// Where someone without a membership ends up:
//   (no reason)     signed out by a 403 MEMBERSHIP_REVOKED; why isn't known yet
//   ?reason=contact they signed in, and there's no payment for them to fix
//   ?reason=ended   Stripe ended the membership after the card kept failing
// A payment that can still be fixed goes to /update-card instead (lapsedMemberPath).

import Link from 'next/link'
import Logo from '@/components/ui/Logo'
import { MEMBERSHIP_CHECKOUT_URL, MEMBERSHIP_JOIN_URL } from '@/lib/constants'

const EMAIL = 'info@linkup.golf'
const PRIMARY = 'inline-flex items-center gap-2 px-6 py-3 rounded-xl text-sm font-semibold transition-all'
const primary = { background: '#85bb65', color: '#002669' }

export default function MembershipRequiredPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  const reason = searchParams.reason
  const ended = reason === 'ended'
  const contact = reason === 'contact'
  const text = ended
    ? { title: 'Your membership has ended', body: 'Your card didn’t go through and the membership ended. Join again to start a new one.' }
    : contact
      ? { title: 'Contact us', body: 'This email doesn’t have an active LinkUp Golf membership. Email us and we’ll help.' }
      : { title: 'Membership required', body: 'Your LinkUp Golf membership isn’t active. If a payment didn’t go through, sign in again and we’ll take you to update your card.' }

  return (
    <div
      className="min-h-screen flex flex-col items-center justify-center px-8 text-center"
      style={{ background: '#002669' }}
    >
      <Logo size={72} className="mb-8" variant="white" />

      <h1 className="font-sans font-black text-2xl text-white mb-3">{text.title}</h1>
      <p className="text-sm text-white/70 leading-relaxed max-w-xs mb-8">{text.body}</p>

      {ended ? <a href={MEMBERSHIP_CHECKOUT_URL} className={PRIMARY} style={primary}>Join again</a>
        : contact ? <a href={`mailto:${EMAIL}`} className={PRIMARY} style={primary}>Email {EMAIL}</a>
        : <Link href="/login" className={PRIMARY} style={primary}>Sign in again</Link>}

      <p className="text-xs text-white/60 mt-10 leading-relaxed max-w-xs">
        {!contact && <>Questions? <a href={`mailto:${EMAIL}`} className="underline underline-offset-2 hover:text-white">Email {EMAIL}</a><br /></>}
        {(ended || contact) && <><Link href="/login" className="underline underline-offset-2 hover:text-white">Back to sign in</Link><br /></>}
        {!ended && <a href={MEMBERSHIP_JOIN_URL} className="underline underline-offset-2 hover:text-white">Learn about membership</a>}
      </p>
    </div>
  )
}
