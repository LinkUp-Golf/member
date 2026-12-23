// /update-card: where a failed-payment email leads (?t=), and where Stripe
// sends a member back once they've entered a new card (?session_id=). Public
// (middleware PUBLIC_ROUTES): a failed payment can lock a member out of the app.

import Logo from '@/components/ui/Logo'
import UpdateCard from './UpdateCard'

export const dynamic = 'force-dynamic'

const one = (v: string | string[] | undefined) => (typeof v === 'string' ? v : null)

export default function UpdateCardPage({ searchParams }: { searchParams: Record<string, string | string[] | undefined> }) {
  return (
    <div className="min-h-screen flex flex-col items-center justify-center px-6 py-10" style={{ background: '#002669' }}>
      <Logo size={64} className="mb-8" variant="white" />
      <div className="w-full max-w-sm bg-white rounded-3xl px-6 pt-7 pb-6 text-center">
        <UpdateCard token={one(searchParams.t)} sessionId={one(searchParams.session_id)} />
      </div>
    </div>
  )
}
