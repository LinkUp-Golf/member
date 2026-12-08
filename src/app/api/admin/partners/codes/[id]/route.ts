export const dynamic = 'force-dynamic'

// DELETE /api/admin/partners/codes/[id]
//   Removes a monthly code (a typo, or one to close early). Trials already
//   started on it are kept and keep the code's name. Admins only.

import type { NextRequest } from 'next/server'
import { NextResponse } from 'next/server'
import { withAdminAuth } from '@/lib/auth/with-auth'
import { createAdminClient } from '@/lib/supabase-server'
import { validateUUID } from '@/lib/validation'
import type { AuthContext } from '@/lib/auth/types'

export const DELETE = withAdminAuth(async (req: NextRequest, _ctx: AuthContext) => {
  const id = req.nextUrl.pathname.split('/').filter(Boolean).at(-1) ?? ''
  if (!validateUUID(id, 'id').valid) return NextResponse.json({ error: 'Not found' }, { status: 404 })
  const { error } = await createAdminClient().from('partner_trial_codes').delete().eq('id', id)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })
  return NextResponse.json({ deleted: true })
})
