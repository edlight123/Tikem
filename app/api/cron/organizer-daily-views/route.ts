import { NextResponse } from 'next/server'
import { adminDb } from '@/lib/firebase/admin'
import { isAuthorizedCronRequest } from '@/lib/cron-auth'
import { sendDiscretionary } from '@/lib/notifications/campaigns'
import { resolveOrgRecipients } from '@/lib/notifications/orgRecipients'
import { marketTimezone } from '@/lib/notifications/policy'
import { eventViewTimezone, isViewableEvent, viewDayKey } from '@/lib/events/views'
import { dailySummaryFigures, shiftDay } from '@/lib/events/view-insights'
import { VIEW_STATS_COLLECTION, readViewDays } from '@/lib/events/views-server'
import { eventOrgId } from '@/lib/organizer/context'
import {
  dailyViewsCapKey,
  dailyViewsCopy,
  dailyViewsText,
  isUpcomingEvent,
  pickPerRecipient,
  type DailyViewsCandidate,
} from '@/lib/notifications/daily-views'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * The organizer's daily views summary (lib/notifications/daily-views.ts).
 *
 * Runs at 06:00 and 17:00 UTC (vercel.json) so every market gets it in its
 * daytime: Australia and the Gulf in the first run, the Americas and Europe in
 * the second; the other run falls in the recipient's quiet hours (policy.ts)
 * and sends nothing. The cap key is per person per UTC day, so nobody hears it
 * twice in a day whichever run reaches them.
 *
 * Reads only events that were viewed in the last two days (event_view_stats
 * updated_at), never the whole events collection.
 */

const LOOKBACK_MS = 48 * 60 * 60 * 1000
/** Ceiling on one run's scan, like the other crons. */
const MAX_STATS_SCANNED = 3000

export async function GET(request: Request) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }

  const now = new Date()
  try {
    const statsSnap = await adminDb
      .collection(VIEW_STATS_COLLECTION)
      .where('updated_at', '>=', new Date(now.getTime() - LOOKBACK_MS))
      .limit(MAX_STATS_SCANNED)
      .get()
    const eventIds: string[] = statsSnap.docs.map((d: any) => d.id)

    // Load the events in chunks (getAll keeps it to one round trip each).
    const events = new Map<string, Record<string, any>>()
    for (let i = 0; i < eventIds.length; i += 200) {
      const chunk = eventIds.slice(i, i + 200)
      const snaps = (await adminDb.getAll(...chunk.map((id) => adminDb.collection('events').doc(id)))) as any[]
      snaps.forEach((s, j) => {
        if (s?.exists) events.set(chunk[j], s.data() || {})
      })
    }

    // Yesterday's figures per eligible event, grouped by org.
    const byOrg = new Map<string, DailyViewsCandidate[]>()
    let considered = 0
    for (const [eventId, event] of events) {
      if (!isViewableEvent(event) || !isUpcomingEvent(event, now)) continue
      const orgId = eventOrgId(event)
      if (!orgId) continue
      considered++
      const today = viewDayKey(now, eventViewTimezone(event, marketTimezone))
      const days = await readViewDays(eventId, [shiftDay(today, -1), shiftDay(today, -2)]).catch(() => ({}))
      const figures = dailySummaryFigures(today, days)
      if (!figures) continue
      const list = byOrg.get(orgId) || []
      list.push({ eventId, title: String(event.title || ''), orgId, ...figures })
      byOrg.set(orgId, list)
    }

    // Who hears about each org's events: owner, admins, managers (event_ops).
    const entries: Array<{ userId: string; candidate: DailyViewsCandidate }> = []
    for (const [orgId, candidates] of byOrg) {
      const recipients = await resolveOrgRecipients({ orgId, kind: 'event_ops' }).catch(() => [] as string[])
      for (const userId of recipients) for (const candidate of candidates) entries.push({ userId, candidate })
    }
    const plan = pickPerRecipient(entries)

    const capKey = dailyViewsCapKey(now)
    let notified = 0
    for (const [userId, c] of plan) {
      const english = dailyViewsCopy(dailyViewsText('en'), c)
      const sent = await sendDiscretionary({
        userId,
        category: 'organizer_daily_views',
        capKey,
        type: 'organizer_daily_views',
        title: english.title,
        body: english.body,
        copy: (user) => dailyViewsCopy(dailyViewsText(user?.language), c),
        url: `/organizer/events/${c.eventId}/analytics`,
        data: { eventId: c.eventId, views: c.views, delta: c.delta, day: c.day },
      })
      if (sent) notified++
    }

    return NextResponse.json({
      ok: true,
      scanned: eventIds.length,
      considered,
      recipients: plan.size,
      notified,
      ...(statsSnap.size >= MAX_STATS_SCANNED ? { truncated: true } : {}),
    })
  } catch (error: any) {
    console.error('[organizer-daily-views] failed', error?.message)
    return NextResponse.json({ error: 'failed' }, { status: 500 })
  }
}
