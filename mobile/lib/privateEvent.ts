/**
 * Reading an event doc that may be private (audit 2026-11-26).
 *
 * firestore.rules lets only the org's team, the event's staff, admins and
 * people holding access read a private event (is_private / visibility
 * 'private'). A ticket holder proves it with event_access/{eventId}_{uid},
 * which the server writes; one issued by a path that did not write it is
 * caught here: on permission-denied, POST /api/events/[id]/private-view checks
 * the ticket (Admin SDK), writes the pass, and the read is retried.
 *
 * Public listings must filter `where('is_private', '==', false)` (see
 * PUBLIC_EVENTS_FILTER) or Firestore rejects the whole query.
 */
import { collection, doc, documentId, getDoc, getDocs, query, where, type DocumentSnapshot } from 'firebase/firestore';
import { db } from '../config/firebase';
import { backendJson } from './api/backend';

/** The constraint every public event listing carries. */
export const publicEventsFilter = () => where('is_private', '==', false);

export function isPermissionDenied(err: unknown): boolean {
  const code = String((err as { code?: unknown })?.code || '');
  return code === 'permission-denied' || /insufficient permissions|permission/i.test(String((err as Error)?.message || ''));
}

/** getDoc for an event, asking the server for a read pass when the event is private. */
export async function getEventDoc(eventId: string): Promise<DocumentSnapshot> {
  const ref = doc(db, 'events', eventId);
  try {
    return await getDoc(ref);
  } catch (err) {
    if (!isPermissionDenied(err)) throw err;
    await backendJson(`/api/events/${encodeURIComponent(eventId)}/private-view`, { method: 'POST' });
    return getDoc(ref);
  }
}

/**
 * Events by id (tickets, saved events). Read in chunks of 30; a chunk holding
 * a private event this account cannot read is refused whole by the rules, so
 * that chunk falls back to one read per id and the unreadable ones are left
 * out.
 */
export async function getEventDocsByIds(ids: string[]): Promise<{ docs: DocumentSnapshot[]; fromCache: boolean }> {
  const uniq = Array.from(new Set(ids.filter(Boolean)));
  const docs: DocumentSnapshot[] = [];
  let fromCache = false;
  for (let i = 0; i < uniq.length; i += 30) {
    const chunk = uniq.slice(i, i + 30);
    try {
      const snap = await getDocs(query(collection(db, 'events'), where(documentId(), 'in', chunk)));
      if (snap.metadata.fromCache) fromCache = true;
      docs.push(...snap.docs);
    } catch (err) {
      if (!isPermissionDenied(err)) throw err;
      const one = await Promise.all(chunk.map((id) => getEventDoc(id).catch(() => null)));
      one.forEach((s) => {
        if (s && s.exists()) docs.push(s);
      });
    }
  }
  return { docs, fromCache };
}
