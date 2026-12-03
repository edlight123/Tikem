import 'server-only'
import { FieldValue } from 'firebase-admin/firestore'
import { adminDb } from '@/lib/firebase/admin'
import { teamSeatIn, eventOrgId } from '@/lib/organizer/context'
import { marketTimezone } from '@/lib/notifications/policy'
import { loadTicketDocsForEvent } from '@/lib/tickets/loadTicketsForEvent'
import { ticketCountsAsSold } from '@/lib/organizer/salesSummary'
import {
  eventViewTimezone,
  viewDayKey,
  type EventViewStats,
  type RecordViewDeps,
} from '@/lib/events/views'
import {
  INSIGHT_RANGE_DAYS,
  buildViewInsights,
  lastDays,
  type DayDoc,
  type ViewInsights,
} from '@/lib/events/view-insights'

/** See lib/events/views.ts for the model. Admin SDK only. */
export const VIEW_STATS_COLLECTION = 'event_view_stats'
const SEEN = 'event_view_seen'

function isAlreadyExists(err: any): boolean {
  return err?.code === 6 || err?.code === 'already-exists' || /already exists/i.test(String(err?.message || ''))
}

export const firestoreViewDeps: RecordViewDeps = {
  async loadEvent(eventId) {
    const snap = await adminDb.collection('events').doc(eventId).get()
    return snap.exists ? snap.data() || {} : null
  },
  async isTeamMember(orgId, uid) {
    try {
      return Boolean(await teamSeatIn(orgId, uid))
    } catch {
      return false
    }
  },
  async claimDedupe(id, expiresAt) {
    try {
      await adminDb.collection(SEEN).doc(id).create({ expires_at: expiresAt })
      return true
    } catch (err) {
      if (isAlreadyExists(err)) return false
      throw err
    }
  },
  // One batch: the event's running totals and the day. A repeat open adds to
  // `views` only; the first open of the day also adds to the unique count and
  // its source bucket.
  async increment(eventId, day, inc) {
    const statsRef = adminDb.collection(VIEW_STATS_COLLECTION).doc(eventId)
    const one = FieldValue.increment(1)
    const root: Record<string, any> = { views: one, updated_at: new Date(), last_day: day }
    if (inc.organizerId) root.organizer_id = inc.organizerId
    const dayData: Record<string, any> = { views: one, day }
    if (inc.unique) {
      root.total = one
      root.sources = { [inc.source]: one }
      dayData.count = one
      dayData.sources = { [inc.source]: one }
    }
    const batch = adminDb.batch()
    batch.set(statsRef, root, { merge: true })
    batch.set(statsRef.collection('days').doc(day), dayData, { merge: true })
    await batch.commit()
  },
  marketTimezone,
}

/** Total page views (every open) and today's (event timezone). Zeros when nothing was counted yet or on error. */
export async function readEventViewStats(eventId: string, event: Record<string, any> | null | undefined): Promise<EventViewStats> {
  try {
    const statsRef = adminDb.collection(VIEW_STATS_COLLECTION).doc(eventId)
    const day = viewDayKey(new Date(), eventViewTimezone(event, marketTimezone))
    const [totalSnap, daySnap] = await Promise.all([statsRef.get(), statsRef.collection('days').doc(day).get()])
    // Every open, like the analytics page's "Views" (not just the first open of the day per
    // viewer, which is its "Unique visitors"): old docs without `views` fall back to the unique count.
    const root = totalSnap.exists ? totalSnap.data() || {} : {}
    const total = Math.max(Number(root.views) || 0, Number(root.total) || 0)
    const dayData = daySnap.exists ? daySnap.data() || {} : {}
    const today = Math.max(Number(dayData.views) || 0, Number(dayData.count) || 0)
    return { total: Number.isFinite(total) ? total : 0, today: Number.isFinite(today) ? today : 0 }
  } catch (err: any) {
    console.warn('[event-views] read failed', err?.message)
    return { total: 0, today: 0 }
  }
}

/** The day docs for `keys` (missing days are simply absent). */
export async function readViewDays(eventId: string, keys: string[]): Promise<Record<string, DayDoc>> {
  if (keys.length === 0) return {}
  const daysCol = adminDb.collection(VIEW_STATS_COLLECTION).doc(eventId).collection('days')
  const snaps = (await adminDb.getAll(...keys.map((k) => daysCol.doc(k)))) as any[]
  const out: Record<string, DayDoc> = {}
  snaps.forEach((s, i) => {
    if (s?.exists) out[keys[i]] = (s.data() || {}) as DayDoc
  })
  return out
}

async function countOrNull(query: any): Promise<number | null> {
  try {
    const snap = await query.count().get()
    const n = Number(snap.data()?.count)
    return Number.isFinite(n) ? n : 0
  } catch (err: any) {
    console.warn('[event-views] count failed', err?.message)
    return null
  }
}

/**
 * Everything the organizer insights panel shows, for one event. Each extra
 * (saves, new followers, tickets) degrades on its own to "not shown" rather
 * than failing the panel.
 */
export async function loadEventViewInsights(
  eventId: string,
  event: Record<string, any>,
  opts: { ticketsSold?: number; now?: Date } = {},
): Promise<ViewInsights> {
  const now = opts.now || new Date()
  const timezone = eventViewTimezone(event, marketTimezone)
  const today = viewDayKey(now, timezone)
  const keys = lastDays(today, INSIGHT_RANGE_DAYS)
  const orgId = eventOrgId(event)
  const since = new Date(now.getTime() - INSIGHT_RANGE_DAYS * 86_400_000)

  const ticketsPromise =
    typeof opts.ticketsSold === 'number'
      ? Promise.resolve(opts.ticketsSold)
      : loadTicketDocsForEvent(eventId)
          .then((docs) => docs.filter((d) => ticketCountsAsSold(d.data() || {})).length)
          .catch(() => 0)

  const [rootSnap, days, ticketsSold, saves, newFollowers] = await Promise.all([
    adminDb
      .collection(VIEW_STATS_COLLECTION)
      .doc(eventId)
      .get()
      .catch(() => null),
    readViewDays(eventId, keys).catch((err: any) => {
      console.warn('[event-views] day read failed', err?.message)
      return {} as Record<string, DayDoc>
    }),
    ticketsPromise,
    countOrNull(adminDb.collection('event_favorites').where('event_id', '==', eventId)),
    orgId
      ? countOrNull(
          adminDb.collection('organizer_follows').where('organizer_id', '==', orgId).where('created_at', '>=', since),
        )
      : Promise.resolve(null),
  ])

  return buildViewInsights({
    timezone,
    today,
    days,
    root: rootSnap?.exists ? rootSnap.data() || {} : null,
    ticketsSold,
    saves,
    newFollowers,
  })
}
