// A draw winner confirms their spot (docs/specs/draws-and-bonus-entries.md):
// selected -> approved, free tickets issued through the approval-list path.
// Signed-in only; the entry is keyed on the caller's uid.

import { NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/auth'
import { confirmSelection } from '@/lib/draws/server'

export const dynamic = 'force-dynamic'

type Ctx = { params: Promise<{ id: string }> }

export async function POST(_request: Request, { params }: Ctx) {
  try {
    const { id } = await params
    const user = await getCurrentUser()
    if (!user) {
      return NextResponse.json({ error: 'Sign in to confirm your spot.', code: 'auth_required' }, { status: 401 })
    }
    const result = await confirmSelection(String(id), user)
    if (!result.ok) return NextResponse.json({ error: result.error, code: result.code }, { status: result.status })
    return NextResponse.json(result)
  } catch (error: any) {
    console.error('[attend-request/confirm] POST failed', error?.message)
    return NextResponse.json({ error: 'Could not confirm your spot.', code: 'server_error' }, { status: 500 })
  }
}
