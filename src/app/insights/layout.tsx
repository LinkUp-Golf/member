// /insights — the business dashboard. Admins, and dashboard-only viewers
// (dashboard_viewers, Greg 2026-12-02), who may hold no golf membership at all:
// the middleware lets this path past the guest redirect and this layout is the
// gate. Decided on the server, before anything renders.

import Image from 'next/image'
import { redirect } from 'next/navigation'
import { unstable_noStore } from 'next/cache'
import { createAdminClient, createServerComponentClient } from '@/lib/supabase-server'
import { canViewInsights, isAdminMember } from '@/lib/insights/server'
import { DEFAULT_LANDING_PATH } from '@/lib/constants'
import SidebarSignOut from '@/components/layout/SidebarSignOut'
import AdminShell from '@/components/admin/AdminShell'
import InsightsTabs from '@/components/insights/InsightsTabs'

export const dynamic = 'force-dynamic'

export default async function InsightsLayout({ children }: { children: React.ReactNode }) {
  // Next's data cache would otherwise keep the first answer (CLAUDE.md, gotcha 7).
  unstable_noStore()

  const supabase = createServerComponentClient()
  const { data: { user } } = await supabase.auth.getUser()
  if (!user) redirect('/login')

  const admin = createAdminClient()
  const isAdmin = await isAdminMember(admin, user.id)
  if (!(await canViewInsights(admin, { isAdmin, email: user.email }))) redirect(DEFAULT_LANDING_PATH)

  // Admins get the admin panel's own menu here, so Insights is one more page of
  // it rather than a dead end. A dashboard-only viewer can open no admin page,
  // so they keep the plain header below.
  if (isAdmin) return <AdminShell><InsightsTabs />{children}</AdminShell>

  return (
    <div className="min-h-screen bg-gray-50 font-sans">
      <header className="bg-green-950 px-4 sm:px-8 py-3 flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          <Image src="/linkup-golf.webp" alt="LinkUp Golf" width={32} height={32} className="rounded-lg flex-shrink-0" priority />
          <div className="min-w-0">
            <div className="text-sm font-semibold truncate" style={{ color: '#85bb65' }}>LinkUp Golf</div>
            <div className="text-[10px] uppercase tracking-widest text-white/40">Insights</div>
          </div>
        </div>
        <SidebarSignOut />
      </header>
      <main className="max-w-6xl mx-auto">{children}</main>
    </div>
  )
}
