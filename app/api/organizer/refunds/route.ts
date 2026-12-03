/**
 * GET /api/organizer/refunds — the organizer's refund REQUESTS across events.
 * READ-ONLY: deciding a request stays POST /api/refunds/process.
 *
 * Query params:
 *   status   pending | processed | all | under_review | approved | denied (default all)
 *   eventId  one event only (same gate as the per-event attendees page)
 *   orgId    an org other than the acting one (a member of it, or a platform admin)
 *   limit    1..100, default 30
 *   cursor   the previous page's nextCursor
 *
 * Response: { refunds: RefundRequestRow[], nextCursor: string | null,
 *             counts: { pending, processed, all } }
 *
 * Who may read (lib/organizer/context.ts, the rules every event page uses):
 * the org's owner, its admins and managers, and platform admins. Door staff,
 * strangers: 403. Signed out: 401. Without eventId/orgId the acting org (the
 * app's X-Tikem-Org header or the web switcher's cookie) is listed.
 */
import { NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/auth'
import { canOnEvent, requireEventAccess, requireOrg } from '@/lib/organizer/context'
import { clampLimit, listOrgRefundRequests, parseFilter } from '@/lib/organizer/refundRequests'

export const dynamic = 'force-dynamic'

export async function GET(request: Request) {
  try {
    const user = await getCurrentUser()
    if (!user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })

    const url = new URL(request.url)
    const eventId = (url.searchParams.get('eventId') || '').trim()
    const requestedOrg = (url.searchParams.get('orgId') || '').trim()

    let orgId: string
    let event: { id: string; data: Record<string, any> } | null = null
    if (eventId) {
      const gate = await requireEventAccess(eventId, 'view')
      if (!gate.ok) return gate.response
      orgId = gate.value.orgId
      event = { id: gate.value.eventId, data: gate.value.event }
    } else if (requestedOrg) {
      // The same test as one of that org's events: owner, admin/manager seat, or platform admin.
      const { allowed } = await canOnEvent(user, { organizer_id: requestedOrg }, 'view')
      if (!allowed) return NextResponse.json({ error: 'Forbidden' }, { status: 403 })
      orgId = requestedOrg
    } else {
      const org = await requireOrg('view')
      if (!org.ok) return org.response
      orgId = org.value.orgId
    }

    const page = await listOrgRefundRequests({
      orgId,
      event,
      filter: parseFilter(url.searchParams.get('status')),
      limit: clampLimit(url.searchParams.get('limit')),
      cursor: url.searchParams.get('cursor'),
    })
    return NextResponse.json(page, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('organizer/refunds list failed', error)
    return NextResponse.json({ error: 'Could not load refund requests.' }, { status: 500 })
  }
}
