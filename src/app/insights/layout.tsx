// /insights — the business dashboard. Admins, and dashboard-only viewers
// (dashboard_viewers, Greg 2026-12-02), who may hold no golf membership at all:
// the middleware lets this path past the guest redirect and this layout is the
// gate. Decided on the server, before anything renders.

import Image from 'next/image'
import Link from 'next/link'
import { redirect } from 'next/navigation'
import { unstable_noStore } from 'next/cache'
import { createAdminClient, createServerComponentClient } from '@/lib/supabase-server'
import { canViewInsights, isAdminMember } from '@/lib/insights/server'
import { DEFAULT_LANDING_PATH } from '@/lib/constants'
import SidebarSignOut from '@/components/layout/SidebarSignOut'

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
        <div className="flex items-center gap-4">
          {isAdmin && (
            <Link href="/admin" className="text-xs text-white/50 hover:text-white/80">← Admin</Link>
          )}
          <SidebarSignOut />
        </div>
      </header>
      <main className="max-w-6xl mx-auto">{children}</main>
    </div>
  )
}
