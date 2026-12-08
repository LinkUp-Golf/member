// /join/<partner>: a partner league's free month (BabesGolf first; Greg,
// 2026-12-07). Public (middleware PUBLIC_ROUTES '/join'). No payment details:
// name, email, phone and the month's code, then sign in as anyone does.
// Rules: src/lib/partners/trial.ts.

import { notFound } from 'next/navigation'
import Logo from '@/components/ui/Logo'
import { partnerConfig, TRIAL_DAYS } from '@/lib/partners/trial'
import TrialSignupForm from './TrialSignupForm'

export const dynamic = 'force-dynamic'

export default function PartnerJoinPage({ params }: { params: { partner: string } }) {
  const partner = partnerConfig(params.partner)
  if (!partner) notFound()

  return (
    <div className="min-h-screen flex flex-col items-center justify-center px-6 py-10" style={{ background: '#002669' }}>
      <Logo size={64} className="mb-8" variant="white" />
      <div className="w-full max-w-sm bg-white rounded-3xl px-6 pt-7 pb-6">
        <h1 className="font-sans font-black text-xl text-center" style={{ color: 'var(--color-green-900)' }}>
          A free month for {partner.name} members
        </h1>
        <p className="text-sm mt-2 leading-relaxed text-center" style={{ color: 'rgba(0,38,105,0.6)' }}>
          Join events, meet the community and use everything in LinkUp Golf for {TRIAL_DAYS} days.
          No card needed.
        </p>
        <TrialSignupForm partnerKey={partner.key} partnerName={partner.name} />
      </div>
    </div>
  )
}
