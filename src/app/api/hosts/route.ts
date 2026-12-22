export const dynamic = 'force-dynamic'

// GET /api/hosts
//   → { hosts: HostIntroduction[] }
//   Every active host, for the member page that introduces them
//   (/meet-the-hosts). No email or phone, and nothing about who a host keeps
//   out of their events. Members only: withAuth refuses guests.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { logger } from '@/lib/logger'
import { loadHostIntroductions } from '@/lib/hosts/profile-store'

export const GET = withAuth(async (_req: NextRequest) => {
  try {
    return NextResponse.json({ hosts: await loadHostIntroductions(createAdminClient()) })
  } catch (err) {
    logger.error('Hosts could not be read', { action: 'hosts.introductions', errorMessage: String(err) })
    return NextResponse.json({ error: 'Could not load the hosts' }, { status: 500 })
  }
})
