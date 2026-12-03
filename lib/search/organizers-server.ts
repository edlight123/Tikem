import 'server-only'
/**
 * Organizer search on the server (ported from Tikra df499750, lib/search/server
 * there). A cached in-memory index of organizer accounts (lib/search/organizers
 * says who and why), matched by name, organization name and handle, folded;
 * the strongest matches get their upcoming, publicly listed event count (a
 * series once), which orders a rank.
 *
 * Tikèm has no server-side event search index, so the "their events join the
 * results" half lives with each caller: /discover filters the events it
 * already loaded by organizersToMerge(), and the app does the same on the
 * phone.
 */
import { unstable_cache } from 'next/cache'
import { adminDb } from '@/lib/firebase/admin'
import { isListable } from '@/lib/events/visibility'
import { eventHasEnded } from '@/lib/home/feed'
import { collapseSeries } from '@/lib/events/series'
import { hiddenFromSearchIds } from '@/lib/search/hidden-accounts'
import { queryTokens } from '@/lib/search/tokens'
import {
  accountRow,
  matchOrganizers,
  organizersToMerge,
  profileHref,
  rankOrganizerHits,
  type OrganizerHit,
  type OrganizerIndexRow,
} from '@/lib/search/organizers'

export type { OrganizerHit } from '@/lib/search/organizers'

/** Most organizer accounts the index reads (a modest set today). */
const ORGANIZER_INDEX_MAX = 5000
/** public_profiles per getAll round trip. */
const GET_ALL_CHUNK = 300
/** Candidates whose upcoming count is looked up (the count orders a rank). */
const COUNTED_CANDIDATES = 12
/** Published events read per organizer for the count. */
const EVENTS_PER_ORGANIZER = 300
export const ORGANIZER_PAGE_MAX = 20

const USER_FIELDS = ['full_name', 'organization_name', 'organization_logo', 'photo_url', 'username', 'is_verified', 'status', 'banned', 'account_status', 'hidden_from_search', 'deleted', 'deleted_at', 'account_deleted', 'privacy'] as const
const PUBLIC_FIELDS = ['full_name', 'organization_name', 'organization_logo', 'photo_url', 'username', 'is_verified', 'hidden_from_search'] as const

async function getAllFields(col: string, ids: string[], fields: readonly string[]): Promise<Map<string, Record<string, any>>> {
  const out = new Map<string, Record<string, any>>()
  for (let i = 0; i < ids.length; i += GET_ALL_CHUNK) {
    const refs = ids.slice(i, i + GET_ALL_CHUNK).map((id) => adminDb.collection(col).doc(id))
    if (!refs.length) continue
    const docs = await (adminDb as any).getAll(...refs, { fieldMask: [...fields] })
    for (const d of docs || []) if (d?.exists) out.set(String(d.id), d.data() || {})
  }
  return out
}

/**
 * Every organizer search may offer, read fresh (the cache below keeps it).
 * Throws on a failed read so a broken index is never cached.
 */
export async function buildOrganizerIndex(): Promise<OrganizerIndexRow[]> {
  const [usersSnap, hidden] = await Promise.all([
    adminDb.collection('users').where('role', '==', 'organizer').select(...USER_FIELDS).limit(ORGANIZER_INDEX_MAX).get(),
    hiddenFromSearchIds(),
  ])
  const users = new Map<string, Record<string, any>>()
  for (const d of usersSnap.docs as any[]) users.set(String(d.id), d.data() || {})
  const pubs = await getAllFields('public_profiles', Array.from(users.keys()), PUBLIC_FIELDS)
  const rows: OrganizerIndexRow[] = []
  for (const [id, u] of Array.from(users.entries())) {
    // The flag list (users docs, server-written) is the trusted one.
    const user = hidden.has(id) ? { ...u, hidden_from_search: true } : u
    const row = accountRow(id, user, pubs.get(id))
    if (row) rows.push(row)
  }
  return rows
}

/** The index, shared across instances, rebuilt at most every five minutes. */
const cachedOrganizerIndex = unstable_cache(buildOrganizerIndex, ['search-organizer-index-v1'], { revalidate: 300, tags: ['search-organizers'] })

/**
 * Upcoming, publicly listed events of one organizer (a recurring series once),
 * as the organizer's public page lists them. 0 on a failed read.
 */
export async function organizerUpcomingCount(id: string, now: number): Promise<number> {
  try {
    const snap = await adminDb
      .collection('events')
      .where('organizer_id', '==', id)
      .where('is_published', '==', true)
      .limit(EVENTS_PER_ORGANIZER)
      .get()
    const upcoming = (snap.docs as any[])
      .map((d) => ({ id: d.id, ...(d.data() || {}) }) as Record<string, any>)
      .filter((e) => isListable(e) && e.status !== 'cancelled' && !eventHasEnded(e, now))
    return collapseSeries(upcoming).length
  } catch {
    return 0
  }
}

type Ranked = { hit: OrganizerHit; rank: number }

async function rankedOrganizers(q: string, opts: { limit?: number; now?: number; exclude?: ReadonlySet<string> } = {}): Promise<Ranked[]> {
  if (!queryTokens(q).length) return []
  const now = opts.now ?? Date.now()
  const limit = Math.min(Math.max(opts.limit || 6, 1), ORGANIZER_PAGE_MAX)
  const index = await cachedOrganizerIndex()
  const matched = matchOrganizers(index, q).filter((m) => !opts.exclude?.has(m.row.id))
  const counted = matched.slice(0, Math.max(COUNTED_CANDIDATES, limit))
  const counts = await Promise.all(counted.map((m) => organizerUpcomingCount(m.row.id, now)))
  const hits: Ranked[] = counted.map((m, i) => ({
    rank: m.rank,
    hit: {
      id: m.row.id,
      name: m.row.name,
      avatar: m.row.logo,
      kind: m.row.kind,
      upcoming_count: counts[i],
      verified: m.row.verified,
      href: profileHref(m.row.id),
    },
  }))
  return rankOrganizerHits(hits).slice(0, limit)
}

/**
 * Organizers whose name, organization name or handle matches `q`, best match
 * first, then the most upcoming events. `exclude`: ids never to offer (the
 * viewer's blocked organizers). `merge`: whose upcoming events should join the
 * event results (lib/search/organizers organizersToMerge).
 */
export async function searchOrganizers(
  q: string,
  opts: { limit?: number; now?: number; exclude?: ReadonlySet<string> } = {}
): Promise<{ organizers: OrganizerHit[]; merge: string[] }> {
  const ranked = await rankedOrganizers(q, opts)
  return { organizers: ranked.map((x) => x.hit), merge: organizersToMerge(ranked) }
}
