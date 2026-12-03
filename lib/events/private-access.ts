/**
 * Private events (audit 2026-11-26): who may read the event doc.
 *
 * An event is private when `is_private === true` or (legacy) `visibility ===
 * 'private'`. firestore.rules lets only the org's team, the event's staff, a
 * platform admin, an access-code grant holder (events/{id}/access_grants/{uid})
 * and a ticket holder read it. A ticket holder proves it with
 * `event_access/{eventId}_{uid}`, written here by the server only.
 *
 * Every event doc carries an explicit boolean `is_private`: public listings
 * query `where('is_private', '==', false)` (a rule cannot be proven for a query
 * that does not say so), and Firestore never matches a doc that lacks the
 * field. scripts/backfill-is-private.mjs stamps it on existing events; every
 * writer that creates an event sets it (privateFlag below, the composers, the
 * publish route).
 */
import { FieldValue } from 'firebase-admin/firestore'
import { adminDb } from '@/lib/firebase/admin'

type PrivateFields = { is_private?: unknown; visibility?: unknown } | null | undefined

export function isPrivateEvent(e: PrivateFields): boolean {
  return !!e && (e.is_private === true || e.visibility === 'private')
}

/** The stored flag for an event doc: `{ is_private: boolean }`. */
export function privateFlag(e: PrivateFields): { is_private: boolean } {
  return { is_private: isPrivateEvent(e) }
}

export function eventAccessDocId(eventId: string, uid: string): string {
  return `${eventId}_${uid}`
}

/** Let this account read a private event's doc (a ticket holder). Admin SDK only. */
export async function grantPrivateEventRead(eventId: string, uid: string): Promise<void> {
  if (!eventId || !uid || uid.startsWith('guest_')) return
  await adminDb
    .collection('event_access')
    .doc(eventAccessDocId(eventId, uid))
    .set({ event_id: eventId, user_id: uid, granted_at: FieldValue.serverTimestamp() }, { merge: true })
}

/**
 * Best-effort, after a ticket is issued: a private event's holder gets a read
 * pass. Public events need none, so nothing is written for them. Never throws:
 * the ticket is already issued and /api/events/[id]/private-view also grants
 * the pass on demand.
 */
export async function grantTicketHolderRead(
  event: PrivateFields,
  eventId: string,
  uid: string | null | undefined
): Promise<void> {
  if (!uid || !isPrivateEvent(event)) return
  try {
    await grantPrivateEventRead(eventId, uid)
  } catch (err) {
    console.error('grantTicketHolderRead failed:', (err as Error)?.message)
  }
}
