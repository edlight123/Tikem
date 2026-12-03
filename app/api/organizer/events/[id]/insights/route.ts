/**
 * GET /api/organizer/events/[id]/insights — page views per day (last 30 days,
 * the event's time zone), totals, where visitors came from, views → tickets,
 * saves, new followers and a one-line takeaway (lib/events/view-insights.ts).
 *
 * Only the event's organizer, their team (any role that may view the event)
 * or a platform admin (requireEventAccess 'view'). The counters themselves
 * live in event_view_stats, which no client may read or write.
 */
import { NextResponse } from 'next/server'
import { requireEventAccess } from '@/lib/organizer/context'
import { loadEventViewInsights } from '@/lib/events/views-server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  if (!id || id.length > 128 || id.includes('/')) {
    return NextResponse.json({ error: 'Event not found' }, { status: 404 })
  }
  const gate = await requireEventAccess(id, 'view')
  if (!gate.ok) return gate.response
  try {
    const insights = await loadEventViewInsights(id, gate.value.event)
    return NextResponse.json({ insights }, { headers: { 'cache-control': 'no-store' } })
  } catch (err: any) {
    console.error('[organizer/insights] failed', err?.message)
    return NextResponse.json({ error: 'Could not load insights' }, { status: 500 })
  }
}
