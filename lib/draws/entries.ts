/**
 * Draw entries: personal-link codes, bonus-entry credit and the entrant count.
 * Spec: docs/specs/draws-and-bonus-entries.md.
 *
 * Kept apart from lib/draws/server.ts because lib/attend-requests/server.ts
 * imports these while the draw itself imports lib/attend-requests/server.
 */

import { randomBytes } from 'node:crypto'
import { adminDb } from '@/lib/firebase/admin'
import { ATTEND_REQUESTS_COLLECTION } from '@/lib/events/approval'
import { BONUS_ENTRIES_MAX, DRAW_STATS_COLLECTION, entryWeight, newRefCode } from '@/lib/draws/rules'
import { notifyBonusEntry } from '@/lib/notifications/draws'

/** A uniform [0, 1) from the OS generator (48 bits). */
export function secureRandom(): number {
  return randomBytes(6).readUIntBE(0, 6) / 2 ** 48
}

/** A code no other entry of this event uses (8 chars from 31: a clash is rare, checked anyway). */
export async function newUniqueRefCode(eventId: string): Promise<string> {
  for (let i = 0; i < 5; i++) {
    const code = newRefCode(secureRandom)
    const clash = await adminDb
      .collection(ATTEND_REQUESTS_COLLECTION)
      .where('event_id', '==', eventId)
      .where('ref_code', '==', code)
      .limit(1)
      .get()
    if (clash.empty) return code
  }
  return newRefCode(secureRandom)
}

/** "N people entered": one doc read, kept by the entry and cancel paths. */
export async function drawEntrantCount(eventId: string): Promise<number> {
  try {
    const snap = await adminDb.collection(DRAW_STATS_COLLECTION).doc(eventId).get()
    return Math.max(0, Number(snap.exists ? snap.data()?.entrants || 0 : 0))
  } catch {
    return 0
  }
}

export async function bumpDrawStats(eventId: string, delta: number): Promise<void> {
  const ref = adminDb.collection(DRAW_STATS_COLLECTION).doc(eventId)
  try {
    await adminDb.runTransaction(async (tx: any) => {
      const snap = await tx.get(ref)
      const entrants = Math.max(0, Number(snap?.exists ? snap.data()?.entrants || 0 : 0) + delta)
      tx.set(ref, { event_id: eventId, entrants, updated_at: new Date().toISOString() }, { merge: true })
    })
  } catch (error) {
    // A count, not a ledger: never fail an entry over it.
    console.warn('[draws] entrant count not updated', { eventId, message: (error as any)?.message })
  }
}

/**
 * Give the owner of `code` one bonus entry for bringing `newEntrantId`.
 * Only another entrant of the same event, only while their entry is still in
 * the draw, and never past BONUS_ENTRIES_MAX. Returns the referrer's request
 * id when credited (or when the cap was already reached: they still brought
 * the person), else null. Never throws.
 */
export async function creditReferrer(params: {
  eventId: string
  event: any
  code: string
  newEntrantId: string
}): Promise<string | null> {
  const { eventId, event, code, newEntrantId } = params
  try {
    const found = await adminDb
      .collection(ATTEND_REQUESTS_COLLECTION)
      .where('event_id', '==', eventId)
      .where('ref_code', '==', code)
      .limit(1)
      .get()
    if (found.empty) return null
    const doc = found.docs[0]
    const ref = doc.ref
    const outcome = await adminDb.runTransaction(async (tx: any) => {
      const snap = await tx.get(ref)
      if (!snap?.exists) return null
      const d = snap.data() || {}
      if (d.event_id !== eventId || d.requester_id === newEntrantId) return null
      if (d.status !== 'pending') return null
      const before = entryWeight(d) - 1
      if (before >= BONUS_ENTRIES_MAX) return { credited: false, entries: entryWeight(d), referrerId: d.requester_id }
      tx.update(ref, { bonus_entries: before + 1, updated_at: new Date().toISOString() })
      return { credited: true, entries: before + 2, referrerId: String(d.requester_id) }
    })
    if (!outcome) return null
    if (outcome.credited) {
      await notifyBonusEntry({
        userId: outcome.referrerId,
        eventId,
        event,
        entries: outcome.entries,
      })
    }
    return ref.id
  } catch (error) {
    console.warn('[draws] referral not credited', { eventId, message: (error as any)?.message })
    return null
  }
}
