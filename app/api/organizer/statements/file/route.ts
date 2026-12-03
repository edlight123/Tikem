/**
 * GET /api/organizer/statements/file?t=<signed token>
 *
 * The app's statement download, opened in the system browser from a link
 * minted by POST ./link. The token (lib/statements/link.ts) names the org,
 * the user, the month and the format, and expires in minutes. Before building
 * the file, access is checked again against Firestore: the user must still see
 * that org's finances (its owner, or an active team seat with the finance
 * grant), so a link never outlives a removed seat.
 */
import { NextResponse } from 'next/server'
import { adminDb } from '@/lib/firebase/admin'
import { teamSeatIn } from '@/lib/organizer/context'
import { monthRange } from '@/lib/statements/monthly'
import { statementFileResponse } from '@/lib/statements/file'
import { statementLinkSecret, verifyStatementToken } from '@/lib/statements/link'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const ORGANIZER_ROLES = new Set(['organizer', 'admin', 'super_admin', 'superadmin'])

/** Still allowed to see `orgId`'s finances (same rule as getOrgContext's financeView). */
async function stillHasFinanceView(userId: string, orgId: string): Promise<boolean> {
  if (userId === orgId) {
    const snap = await adminDb.collection('users').doc(userId).get()
    if (!snap.exists) return false
    const d = snap.data() || {}
    const role = String(d.role || '').trim().toLowerCase().replace(/[\s-]+/g, '_')
    const verified = Boolean(d.is_verified) || d.verification_status === 'approved'
    return ORGANIZER_ROLES.has(role) || verified
  }
  const seat = await teamSeatIn(orgId, userId)
  return Boolean(seat?.financeView)
}

function denied(status: number, message: string) {
  return new NextResponse(message, {
    status,
    headers: { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'private, no-store' },
  })
}

export async function GET(request: Request) {
  const token = new URL(request.url).searchParams.get('t')
  const check = verifyStatementToken(token, statementLinkSecret())
  if (!check.ok) {
    return denied(check.reason === 'expired' ? 410 : 403, check.reason === 'expired'
      ? 'This statement link has expired. Download it again from the Tikèm app.'
      : 'This statement link is not valid.')
  }
  const { orgId, userId, month, format, lang } = check.claims
  const range = monthRange(month)
  if (!range) return denied(400, 'This statement link is not valid.')
  if (!(await stillHasFinanceView(userId, orgId))) return denied(403, 'You no longer have access to these finances.')

  return statementFileResponse({ orgId, month, range, format, lang })
}
