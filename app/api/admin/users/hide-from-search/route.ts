/**
 * POST /api/admin/users/hide-from-search (admin)
 *
 * Keeps review, test and demo accounts out of public search and suggestions
 * (Tikra TestFlight 2026-11-27: its App Store reviewer
 * demo organization, showed under Organizations). Sets the server-only flag
 * `hidden_from_search` on users/{uid} and its public_profiles/{uid} mirror
 * (lib/search/hidden-accounts). Never deletes or disables an account: App
 * Review still signs in with it.
 *
 * Body:
 *   emails?: string[]          accounts by sign-in email (default: the
 *                               REVIEWER_ACCOUNT_EMAILS env list, comma-separated)
 *   uids?: string[]            accounts by uid
 *   includeNameMatches?: bool  also flag every account whose name looks like a
 *                               test / review / demo one (always listed in
 *                               `suggestions` so the dry run shows them first)
 *   hidden?: bool              false to show an account again (default true)
 *   unlistEvents?: bool        also make their upcoming events link-only
 *                               (show_on_explore false, marked so hidden:false
 *                               with unlistEvents restores exactly those)
 *   apply?: bool               default false = dry run, nothing written
 *
 * Returns { dryRun, targets: [{ uid, name, email, hiddenNow, events }], suggestions, notFound }.
 */
import { NextRequest } from 'next/server'
import { revalidateTag } from 'next/cache'
import { requireAdmin } from '@/lib/auth'
import { adminAuth, adminDb } from '@/lib/firebase/admin'
import { adminError, adminOk } from '@/lib/api/admin-response'
import { HIDDEN_FROM_SEARCH_FIELD, clearHiddenFromSearchCache, looksLikeTestAccount } from '@/lib/search/hidden-accounts'

export const dynamic = 'force-dynamic'
export const maxDuration = 120

/** Marks an event this route made link-only, so showing the account again restores only those. */
const UNLISTED_MARK = 'unlisted_by_search_hide'
const NAME_SCAN_MAX = 5000

const strList = (v: unknown, max = 50): string[] =>
  Array.isArray(v) ? v.filter((x) => typeof x === 'string' && x.trim()).map((x) => String(x).trim()).slice(0, max) : []

export async function POST(request: NextRequest) {
  const { user } = await requireAdmin()
  if (!user) return adminError('Unauthorized', 401)

  const body = await request.json().catch(() => ({} as any))
  const apply = body?.apply === true
  const hidden = body?.hidden !== false
  const unlistEvents = body?.unlistEvents === true
  const envEmails = String(process.env.REVIEWER_ACCOUNT_EMAILS || '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  const emails = strList(body?.emails).length ? strList(body?.emails) : envEmails
  const uids = new Set(strList(body?.uids))

  // Sign-in emails → uids.
  const notFound: string[] = []
  const emailOf = new Map<string, string>()
  for (const email of emails) {
    try {
      const u = await adminAuth.getUserByEmail(email.toLowerCase())
      uids.add(u.uid)
      emailOf.set(u.uid, email)
    } catch {
      notFound.push(email)
    }
  }

  // Names that look like test / review / demo accounts: suggested, flagged only when asked.
  const suggestions: Array<{ uid: string; name: string }> = []
  try {
    const snap = await adminDb.collection('public_profiles').select('organization_name', 'full_name', HIDDEN_FROM_SEARCH_FIELD).limit(NAME_SCAN_MAX).get()
    for (const d of snap.docs) {
      const data = d.data() || {}
      const name = String(data.organization_name || data.full_name || '')
      if (looksLikeTestAccount(data.organization_name) || looksLikeTestAccount(data.full_name)) {
        suggestions.push({ uid: d.id, name })
        if (body?.includeNameMatches === true) uids.add(d.id)
      }
    }
  } catch (err: any) {
    console.warn('[hide-from-search] name scan failed', err?.message)
  }

  const nowIso = new Date().toISOString()
  const targets: Array<{ uid: string; name: string; email: string | null; hiddenNow: boolean; events: number }> = []
  for (const uid of Array.from(uids).slice(0, 100)) {
    const [userSnap, profileSnap] = await Promise.all([
      adminDb.collection('users').doc(uid).get(),
      adminDb.collection('public_profiles').doc(uid).get(),
    ])
    if (!userSnap.exists && !profileSnap.exists) {
      notFound.push(uid)
      continue
    }
    const u = (userSnap.exists ? userSnap.data() : {}) || {}
    const p = (profileSnap.exists ? profileSnap.data() : {}) || {}

    // Their events this would make link-only (or list again).
    let eventDocs: any[] = []
    if (unlistEvents) {
      const q = hidden
        ? adminDb.collection('events').where('organizer_id', '==', uid).where('is_published', '==', true)
        : adminDb.collection('events').where('organizer_id', '==', uid).where(UNLISTED_MARK, '==', true)
      eventDocs = ((await q.limit(500).get().catch(() => null))?.docs || []).filter((d: any) =>
        hidden ? (d.data() || {}).show_on_explore !== false : true
      )
    }

    targets.push({
      uid,
      name: String(p.organization_name || u.organization_name || p.full_name || u.full_name || ''),
      email: emailOf.get(uid) || null,
      hiddenNow: u[HIDDEN_FROM_SEARCH_FIELD] === true,
      events: eventDocs.length,
    })

    if (!apply) continue
    const flag = hidden ? { [HIDDEN_FROM_SEARCH_FIELD]: true, hidden_from_search_at: nowIso } : { [HIDDEN_FROM_SEARCH_FIELD]: false, hidden_from_search_at: null }
    if (userSnap.exists) await userSnap.ref.set(flag, { merge: true })
    if (profileSnap.exists) await profileSnap.ref.set(flag, { merge: true })
    if (eventDocs.length) {
      const batch = adminDb.batch()
      for (const d of eventDocs) {
        batch.update(d.ref, hidden ? { show_on_explore: false, [UNLISTED_MARK]: true } : { show_on_explore: true, [UNLISTED_MARK]: false })
      }
      await batch.commit()
    }
  }
  if (apply) {
    clearHiddenFromSearchCache()
    // The organizer search index (lib/search/organizers-server) is rebuilt on its next read.
    try {
      revalidateTag('search-organizers')
    } catch {
      // Outside a request (tests): nothing cached to drop.
    }
  }

  return adminOk({ dryRun: !apply, hidden, unlistEvents, targets, suggestions: suggestions.slice(0, 100), notFound })
}
