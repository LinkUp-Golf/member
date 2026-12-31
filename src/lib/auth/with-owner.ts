// withOwnerAuth: withAuth for the routes only the owner may use. Server-only.
// Anyone else, other admins included, gets 404. The address is read from the
// member row, which only a GHL change or the owner's own sign-in can hold.

import { NextResponse, type NextRequest } from 'next/server'
import { withAuth } from './with-auth'
import type { AuthContext } from './types'
import { isOwnerEmail } from './owner'
import { createAdminClient } from '@/lib/supabase-server'

type Handler = (
  req: NextRequest,
  ctx: AuthContext,
  routeCtx?: { params: Record<string, string> },
) => Promise<NextResponse>

export function withOwnerAuth(handler: Handler) {
  return withAuth(
    async (req: NextRequest, ctx: AuthContext, routeCtx?: { params: Record<string, string> }) => {
      const { data } = await createAdminClient().from('members').select('email').eq('id', ctx.userId).maybeSingle()
      if (!isOwnerEmail(data?.email as string | undefined)) {
        return NextResponse.json({ error: 'Not found' }, { status: 404 })
      }
      const res = await handler(req, ctx, routeCtx)
      res.headers.set('Cache-Control', 'no-store')
      return res
    },
    { requireAdmin: true, skipGHLCheck: true },
  )
}
