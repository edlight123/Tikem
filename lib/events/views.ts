/**
 * Event page views: how many people opened an event's page.
 *
 * One view = one viewer, one event, one day (in the event's own timezone).
 * The viewer is the signed-in uid when there is one, else an opaque random
 * device id (AsyncStorage in the app, an HttpOnly cookie on the web). Nothing
 * personal is stored: the dedupe marker's document id is a SHA-256 of
 * event|viewer|day, and it carries only an `expires_at` so a Firestore TTL
 * policy can sweep it. IPs are used only for an in-memory throttle.
 *
 * The organizer and their team never count, and only published, visible
 * events count.
 *
 * Two numbers per day: `views` (every counted page open, repeats included)
 * and `count` (unique viewers: the first open per viewer per day). The source
 * bucket (lib/events/view-source.ts) is recorded once per unique viewer-day,
 * so a reload never shifts "where views came from".
 *
 * Storage (Admin SDK only; firestore.rules denies every client read and write):
 *   event_view_stats/{eventId}             { total, views, sources.{bucket},
 *                                            organizer_id, last_day, updated_at }
 *   event_view_stats/{eventId}/days/{day}  { count, views, sources.{bucket}, day }
 *   event_view_seen/{sha256}               { expires_at }
 * `total` and `count` are unique viewer-days (the original fields, kept).
 *
 * Counts live outside the event doc on purpose: events/{id} is world-readable
 * and listened to by the app, so a write per view there would leak the number
 * and wake every open event screen.
 *
 * TTL (one-time setup, by the owner): without a TTL policy the markers are
 * never deleted (counting still works, they just pile up). Either
 *   firebase deploy --only firestore:indexes --project event-haiti
 * (firestore.indexes.json carries the fieldOverride with "ttl": true), or
 *   gcloud firestore fields ttls update expires_at \
 *     --collection-group=event_view_seen --enable-ttl --project=event-haiti
 * or in the console: Firestore > Time-to-live > Create policy, collection
 * group `event_view_seen`, timestamp field `expires_at`. Firestore deletes
 * expired docs within about a day of expiry, which is why VIEW_SEEN_TTL_MS
 * keeps a day of margin.
 */
import { createHash } from 'node:crypto'
import { isLikelyBot } from '@/lib/attribution'
import type { ViewSource } from '@/lib/events/view-source'

export const VIEW_EVENT_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/
export const VIEW_DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/
export const VIEWER_COOKIE = 'tk_vid'
/** Dedupe markers outlive their day by a margin so a TTL sweep never races "today". */
export const VIEW_SEEN_TTL_MS = 2 * 24 * 60 * 60 * 1000

const DEFAULT_TZ = 'America/New_York'

/** The event's timezone: its own field, else its market's, else Eastern. */
export function eventViewTimezone(
  event: Record<string, any> | null | undefined,
  marketTimezone: (country?: string | null) => string | null = () => null,
): string {
  const own = typeof event?.timezone === 'string' ? event.timezone.trim() : ''
  if (own && isValidTimeZone(own)) return own
  const market = marketTimezone(event?.country)
  if (market && isValidTimeZone(market)) return market
  return DEFAULT_TZ
}

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz })
    return true
  } catch {
    return false
  }
}

/** 'YYYY-MM-DD' for `now` in `tz`. */
export function viewDayKey(now: Date, tz: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: isValidTimeZone(tz) ? tz : DEFAULT_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now)
  const get = (type: string) => parts.find((p) => p.type === type)?.value || ''
  return `${get('year')}-${get('month')}-${get('day')}`
}

export function normalizeDeviceId(raw: unknown): string | null {
  const id = typeof raw === 'string' ? raw.trim() : ''
  return VIEW_DEVICE_ID_PATTERN.test(id) ? id : null
}

/** Who is viewing: uid first, then the app's device id, then the web cookie. */
export function viewerKey(input: { uid?: string | null; deviceId?: unknown; cookieId?: unknown }): string | null {
  const uid = typeof input.uid === 'string' ? input.uid.trim() : ''
  if (uid) return `u:${uid}`
  const device = normalizeDeviceId(input.deviceId)
  if (device) return `d:${device}`
  const cookie = normalizeDeviceId(input.cookieId)
  if (cookie) return `c:${cookie}`
  return null
}

/**
 * A repeat open by the same viewer counts toward total views at most once per
 * this window per event: reloading the page must not inflate the figure
 * (security review, PR #133).
 */
export const VIEW_REPEAT_WINDOW_MS = 30 * 60 * 1000

/** The 30-minute bucket a moment falls in (UTC epoch buckets). */
export function viewRepeatBucket(now: Date): string {
  return `open:${Math.floor(now.getTime() / VIEW_REPEAT_WINDOW_MS)}`
}

/** Document id of the once-per-day marker. Hashed: no viewer id is stored in clear. */
export function viewDedupeId(eventId: string, viewer: string, day: string): string {
  return createHash('sha256').update(`${eventId}|${viewer}|${day}`).digest('hex').slice(0, 40)
}

/** Published, not rejected, not hidden for review. */
export function isViewableEvent(event: Record<string, any> | null | undefined): boolean {
  if (!event) return false
  if (!(event.is_published === true || event.status === 'published')) return false
  if (event.rejected === true || event.hidden_pending_review === true) return false
  return true
}

export function eventOwnerId(event: Record<string, any> | null | undefined): string {
  return String(event?.organizer_id || event?.organizerId || '')
}

/**
 * Crawlers, link previews and prefetches. The user agent is the main signal
 * (lib/attribution isLikelyBot: empty UA, bot/crawler/preview names, scripts);
 * on top of it, a request the edge has flagged as a bot (`x-vercel-bot*`
 * headers, when present) and a browser prefetch (`Sec-Purpose: prefetch`)
 * never count.
 */
export function isBotViewRequest(headers: { get(name: string): string | null }): boolean {
  if (isLikelyBot(headers.get('user-agent'))) return true
  for (const name of ['x-vercel-bot', 'x-vercel-verified-bot', 'x-vercel-bot-name']) {
    const v = (headers.get(name) || '').trim().toLowerCase()
    if (v && v !== '0' && v !== 'false') return true
  }
  const purpose = `${headers.get('sec-purpose') || ''} ${headers.get('purpose') || ''} ${headers.get('x-moz') || ''}`
  if (/prefetch|prerender/i.test(purpose)) return true
  return false
}

export type ViewOutcome = 'counted' | 'deduped' | 'own' | 'not_public' | 'invalid' | 'no_viewer'

export interface ViewIncrement {
  /** First open by this viewer today: counts toward `count` and the source. */
  unique: boolean
  source: ViewSource
  organizerId: string
}

export interface RecordViewDeps {
  loadEvent(eventId: string): Promise<Record<string, any> | null>
  /** Active member of the event's org (owner is checked separately). */
  isTeamMember(orgId: string, uid: string): Promise<boolean>
  /** Create the marker; false when it already existed (already counted today). */
  claimDedupe(id: string, expiresAt: Date): Promise<boolean>
  increment(eventId: string, day: string, inc: ViewIncrement): Promise<void>
  marketTimezone?: (country?: string | null) => string | null
  now?: () => Date
}

export async function recordEventView(
  input: { eventId: string; uid?: string | null; deviceId?: unknown; cookieId?: unknown; source?: ViewSource | null },
  deps: RecordViewDeps,
): Promise<ViewOutcome> {
  const eventId = String(input.eventId || '').trim()
  if (!VIEW_EVENT_ID_PATTERN.test(eventId)) return 'invalid'
  const viewer = viewerKey(input)
  if (!viewer) return 'no_viewer'

  const event = await deps.loadEvent(eventId)
  if (!isViewableEvent(event)) return 'not_public'

  const uid = typeof input.uid === 'string' ? input.uid.trim() : ''
  if (uid) {
    const owner = eventOwnerId(event)
    if (owner && owner === uid) return 'own'
    if (owner && (await deps.isTeamMember(owner, uid))) return 'own'
  }

  const now = (deps.now || (() => new Date()))()
  // At most one counted open per viewer per event per 30-minute bucket. The
  // short-lived marker sits beside the daily ones (event_view_seen, TTL on
  // expires_at) and is hashed the same way.
  const bucket = viewRepeatBucket(now)
  const bucketEnd = (Math.floor(now.getTime() / VIEW_REPEAT_WINDOW_MS) + 1) * VIEW_REPEAT_WINDOW_MS
  const openFresh = await deps.claimDedupe(viewDedupeId(eventId, viewer, bucket), new Date(bucketEnd + 60_000))
  if (!openFresh) return 'deduped'
  const day = viewDayKey(now, eventViewTimezone(event, deps.marketTimezone))
  const fresh = await deps.claimDedupe(viewDedupeId(eventId, viewer, day), new Date(now.getTime() + VIEW_SEEN_TTL_MS))
  await deps.increment(eventId, day, {
    unique: fresh,
    source: input.source || 'direct',
    organizerId: eventOwnerId(event),
  })
  return fresh ? 'counted' : 'deduped'
}

export interface EventViewStats {
  total: number
  today: number
}
