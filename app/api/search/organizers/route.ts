/**
 * GET /api/search/organizers?q=…&limit=6
 *   → { organizers: [{ id, name, avatar, kind: 'person'|'org', upcoming_count,
 *       verified, href }], merge: string[] }
 *
 * Organizer search (lib/search/organizers-server, ported from Tikra
 * df499750) for the app's Search screen. Public data only, no sign-in.
 * `merge`: the organizers whose upcoming events belong with the event results
 * (the strong name matches). Review, test and demo accounts
 * (hidden_from_search) and banned or deactivated ones are never offered.
 * Rate-limited per IP, cached briefly at the edge.
 */
import { NextResponse } from 'next/server'
import { searchOrganizers } from '@/lib/search/organizers-server'
import { queryTokens } from '@/lib/search/tokens'
import { clientIpKey, consumeRateLimit } from '@/lib/rate-limit'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/** Per IP: each new `q` misses the edge cache and may count up to 12 organizers' events. */
const SEARCH_LIMIT_PER_MINUTE = 60

export async function GET(request: Request) {
  const p = new URL(request.url).searchParams
  const q = String(p.get('q') || '').slice(0, 100)
  if (!queryTokens(q).length) return NextResponse.json({ organizers: [], merge: [] })
  // Fails open: a counter hiccup must not take search down for everyone.
  const { limited } = await consumeRateLimit({
    key: `search-organizers:${clientIpKey(request)}`,
    limit: SEARCH_LIMIT_PER_MINUTE,
    windowMs: 60_000,
    failOpen: true,
  })
  if (limited) return NextResponse.json({ organizers: [], merge: [], error: 'rate_limited' }, { status: 429 })
  try {
    const r = await searchOrganizers(q, { limit: Number(p.get('limit')) || 6 })
    return NextResponse.json(r, { headers: { 'Cache-Control': 'public, s-maxage=60, stale-while-revalidate=300' } })
  } catch (e: any) {
    console.error('[search/organizers] failed', e?.message)
    return NextResponse.json({ organizers: [], merge: [] }, { status: 200 })
  }
}
