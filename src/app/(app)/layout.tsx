import AppNav from '@/components/layout/AppNav'
import ActivityTracker from '@/components/providers/ActivityTracker'
import LaunchRedirect from '@/components/providers/LaunchRedirect'
import { CancellationPolicyProvider } from '@/components/providers/CancellationPolicyProvider'
import { CalendarLiveProvider } from '@/components/providers/CalendarLiveProvider'
import { stripeEnabled } from '@/lib/stripe/config'
import { calendarLive } from '@/lib/calendar/live'

// Server Component — no client JS for this wrapper.
// AppNav (usePathname for active-state), ActivityTracker (records which
// areas a member visits), LaunchRedirect (old home-screen icons open on
// /home; it sends them to Book), CancellationPolicyProvider (whether late
// cancellations are invoiced) and CalendarLiveProvider (whether the community
// calendar has replaced Book), both read here on the server, are the only
// client boundaries.
export const dynamic = 'force-dynamic'

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const live = await calendarLive()
  return (
    <CancellationPolicyProvider enabled={stripeEnabled()}>
      <CalendarLiveProvider live={live}>
        <ActivityTracker />
        <LaunchRedirect />
        <AppNav>{children}</AppNav>
      </CalendarLiveProvider>
    </CancellationPolicyProvider>
  )
}
