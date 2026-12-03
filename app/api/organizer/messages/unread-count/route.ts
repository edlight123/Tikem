/**
 * GET /api/organizer/messages/unread-count — { unreadCount } for the acting
 * org, every event: the organizer Messages tab badge. Two aggregate counts, no
 * thread reads (countUnreadForOrganizer). Same gate as GET
 * /api/organizer/messages (requireOrg('view')). The web nav fetches it once
 * after load and keeps it for a minute (components/organizer/useUnreadMessages).
 */
import { NextResponse } from 'next/server'
import { requireOrg } from '@/lib/organizer/context'
import { countUnreadForOrganizer } from '@/lib/organizer-messages'

export const dynamic = 'force-dynamic'

export async function GET() {
  try {
    const org = await requireOrg('view')
    if (!org.ok) return org.response
    const unreadCount = await countUnreadForOrganizer(org.value.orgId)
    return NextResponse.json(
      { unreadCount },
      // Per-user and short: the browser may reuse it while moving between pages.
      { headers: { 'Cache-Control': 'private, max-age=30' } },
    )
  } catch (error) {
    console.error('organizer/messages unread-count failed', error)
    return NextResponse.json({ error: 'Could not count messages.' }, { status: 500 })
  }
}
