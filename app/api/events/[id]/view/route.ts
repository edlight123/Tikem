/**
 * POST /api/events/[id]/view: count one page view (lib/events/views.ts).
 *
 * Fire-and-forget from the web event page and the app's event screen: always
 * answers 204 (counted, deduped, own view, throttled or junk alike) with the
 * reason in `x-tikem-view`. Body (app): { deviceId, src } — an opaque random
 * id kept in AsyncStorage, and the bucket for the screen the viewer came from.
 * Body (web): { referrer, search, src? } — document.referrer and the page's
 * query string, classified here (lib/events/view-source.ts). The web has no
 * body id; it gets an HttpOnly `tk_vid` cookie (random, no personal data)
 * issued here on first view.
 *
 * Hygiene: obvious bots and prefetches ignored (isBotViewRequest); a per-IP
 * in-memory throttle, plus the shared Firestore limiter (consumeRateLimit,
 * hashed key) for signed-out callers, who are the ones able to cycle ids, and
 * one keyed on the uid for signed-in callers; the IP is never stored. A repeat
 * open by the same viewer counts toward total views at most once per 30
 * minutes per event (lib/events/views VIEW_REPEAT_WINDOW_MS). Unique viewers count once per event per day; the
 * organizer and their team never count; published events only.
 */
import { randomBytes } from 'node:crypto'
import { NextResponse } from 'next/server'
import { createIpRateLimiter } from '@/lib/attribution'
import { clientIp, consumeRateLimit } from '@/lib/rate-limit'
import { getServerSession } from '@/lib/firebase/server'
import { VIEWER_COOKIE, isBotViewRequest, normalizeDeviceId, recordEventView } from '@/lib/events/views'
import { classifyViewSource } from '@/lib/events/view-source'
import { ACCEPTED_LINK_HOSTS } from '@/lib/site-url'
import { firestoreViewDeps } from '@/lib/events/views-server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

// 30 views / minute / IP / instance: room for a household on one carrier NAT
// browsing a few events, not for a script cycling device ids.
const limiter = createIpRateLimiter({ limit: 30, windowMs: 60_000 })
const COOKIE_MAX_AGE = 365 * 24 * 60 * 60

function readCookie(request: Request, name: string): string | null {
  const header = request.headers.get('cookie') || ''
  for (const part of header.split(';')) {
    const [k, ...rest] = part.trim().split('=')
    if (k === name) return rest.join('=')
  }
  return null
}

function done(reason: string, setCookie?: string) {
  const res = new NextResponse(null, { status: 204, headers: { 'x-tikem-view': reason, 'cache-control': 'no-store' } })
  if (setCookie) res.headers.append('set-cookie', setCookie)
  return res
}

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await params
    if (isBotViewRequest(request.headers)) return done('bot')
    const ip = clientIp(request)
    if (limiter.hit(ip)) return done('throttled')

    const body = await request.json().catch(() => null)
    const deviceId = normalizeDeviceId(body?.deviceId)
    let ownHost = ''
    try {
      ownHost = new URL(request.url).hostname
    } catch {
      ownHost = ''
    }
    const source = classifyViewSource({
      src: body?.src,
      referrer: body?.referrer,
      search: typeof body?.search === 'string' ? body.search.slice(0, 1024) : null,
      selfHosts: [...ACCEPTED_LINK_HOSTS, ...(ownHost ? [ownHost] : [])],
    })

    let uid: string | null = null
    try {
      const { user } = await getServerSession()
      uid = user?.id || null
    } catch {
      uid = null
    }

    // Signed-out callers share one cross-instance budget per IP (hashed by
    // consumeRateLimit). Fails open: a limiter outage must not stop counting.
    if (!uid) {
      const { limited } = await consumeRateLimit({ key: `event-view:${ip}`, limit: 120, windowMs: 10 * 60_000, failOpen: true })
      if (limited) return done('throttled')
    } else {
      // Signed-in callers get their own cross-instance budget, keyed on the uid.
      const { limited } = await consumeRateLimit({ key: `event-view:uid:${uid}`, limit: 120, windowMs: 10 * 60_000, failOpen: true })
      if (limited) return done('throttled')
    }

    let cookieId = normalizeDeviceId(readCookie(request, VIEWER_COOKIE))
    let setCookie: string | undefined
    if (!uid && !deviceId && !cookieId) {
      cookieId = randomBytes(16).toString('hex')
      const secure = new URL(request.url).protocol === 'https:'
      setCookie = `${VIEWER_COOKIE}=${cookieId}; Max-Age=${COOKIE_MAX_AGE}; Path=/api/events; HttpOnly; SameSite=Lax${secure ? '; Secure' : ''}`
    }

    const outcome = await recordEventView({ eventId: id, uid, deviceId, cookieId, source }, firestoreViewDeps)
    return done(outcome, setCookie)
  } catch (err: any) {
    console.warn('[events/view] failed', err?.message)
    return done('error')
  }
}
