import 'server-only'
/**
 * Accounts kept out of public search and suggestions: the App Store / Play
 * review demo accounts and other test or demo organizations (ported from
 * Tikra, where the reviewer's demo organization showed in search).
 * The accounts stay (App Review signs in with them); they just aren't offered
 * to the public.
 *
 * The flag is `hidden_from_search: true` on users/{uid}, written only by the
 * server (firestore.rules forbid the owner to add, change or drop it; admin
 * route POST /api/admin/users/hide-from-search sets it), and mirrored on
 * public_profiles/{uid}. The users copy is the one trusted: the owner writes
 * their own projection.
 */
import { adminDb } from '@/lib/firebase/admin'

export const HIDDEN_FROM_SEARCH_FIELD = 'hidden_from_search'

/** Whether a users / public_profiles doc is flagged. */
export function isHiddenFromSearch(data: unknown): boolean {
  return !!data && typeof data === 'object' && (data as any)[HIDDEN_FROM_SEARCH_FIELD] === true
}

/**
 * Names that look like a test, review or demo account. Only a SUGGESTION for
 * the admin route's dry run (a real "Quran Review Circle" must never be hidden
 * by its name alone): nothing is hidden without an admin applying it.
 */
export function looksLikeTestAccount(name: unknown): boolean {
  const s = String(name ?? '').toLowerCase()
  return /\b(app ?review|reviewer|review (account|community|organi[sz]er|team)|test(ing)? (account|org|organi[sz]ation|organi[sz]er|community)|demo|sandbox|qa account)\b/.test(s)
}

const TTL_MS = 5 * 60_000
let cache: { at: number; ids: Set<string> } | null = null

/** Every flagged uid (a handful), read once per five minutes per instance. Empty on a failed read. */
export async function hiddenFromSearchIds(now: number = Date.now()): Promise<Set<string>> {
  if (cache && now - cache.at < TTL_MS) return cache.ids
  try {
    const snap = await adminDb.collection('users').where(HIDDEN_FROM_SEARCH_FIELD, '==', true).select().limit(500).get()
    const ids = new Set<string>((snap.docs || []).map((d: any) => String(d.id)))
    cache = { at: now, ids }
    return ids
  } catch (err: any) {
    console.warn('[hidden-accounts] read failed', err?.message)
    return cache?.ids || new Set<string>()
  }
}

/** Tests, and the admin route after a change: read the flags again. */
export function clearHiddenFromSearchCache(): void {
  cache = null
}
