'use client'

// The dashboard's pages, for admins. A dashboard-only viewer has only
// Community Mix, so the layout doesn't draw this for them.

import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { cn } from '@/lib/utils'

const TABS = [
  { href: '/insights', label: 'Community Mix' },
  { href: '/insights/revenue', label: 'Revenue' },
]

export default function InsightsTabs() {
  const pathname = usePathname()
  return (
    <nav aria-label="Insights" className="flex gap-1 border-b border-gray-200 bg-white px-4 sm:px-8">
      {TABS.map(t => (
        <Link
          key={t.href}
          href={t.href}
          aria-current={pathname === t.href ? 'page' : undefined}
          className={cn(
            '-mb-px border-b-2 px-3 py-3 text-sm font-medium',
            pathname === t.href ? 'border-green-700 text-green-800' : 'border-transparent text-gray-500 hover:text-gray-800',
          )}
        >
          {t.label}
        </Link>
      ))}
    </nav>
  )
}
