/**
 * Draws: the server side (docs/specs/draws-and-bonus-entries.md).
 *
 * A draw event is an approval-list event; its entries are attend_requests.
 * This module adds the draw (pending -> selected), the winner's confirmation
 * (selected -> approved, tickets through issueRequestTickets), the close
 * (pending -> not_selected) and the expiry sweep (selected -> expired).
 */

import { adminDb } from '@/lib/firebase/admin'
import { ATTEND_REQUESTS_COLLECTION, attendRequestId } from '@/lib/events/approval'
import {
  DRAW_RUNS_COLLECTION,
  drawConfirmHours,
  effectiveDrawStatus,
  entryWeight,
  isDrawEvent,
  pickDrawWinners,
  selectionLive,
} from '@/lib/draws/rules'
import { secureRandom } from '@/lib/draws/entries'
import { issueRequestTickets, requesterView, type AttendRequestDoc, type Refusal } from '@/lib/attend-requests/server'
import { seatsLeftNow } from '@/lib/waitlist'
import {
  notifyDrawConfirmed,
  notifyDrawExpired,
  notifyDrawNotSelected,
  notifyDrawSelected,
} from '@/lib/notifications/draws'

function refuse(status: number, code: string, error: string): Refusal {
  return { ok: false, status, error, code }
}

async function entriesOf(eventId: string): Promise<Array<{ id: string; ref: any; d: AttendRequestDoc }>> {
  const snap = await adminDb.collection(ATTEND_REQUESTS_COLLECTION).where('event_id', '==', eventId).get()
  return (snap?.docs || []).map((doc: any) => ({ id: doc.id, ref: doc.ref, d: doc.data() as AttendRequestDoc }))
}

const partySize = (d: AttendRequestDoc) => 1 + (Array.isArray(d.plus_ones) ? d.plus_ones.length : 0)

/** The numbers the host's draw panel shows. */
export async function drawSummary(eventId: string, event: any, now: number = Date.now()) {
  const rows = await entriesOf(eventId)
  let entrants = 0
  let pending = 0
  let totalEntries = 0
  let heldSeats = 0
  let selected = 0
  let confirmed = 0
  let expired = 0
  let notSelected = 0
  for (const { d } of rows) {
    const s = effectiveDrawStatus(d, now)
    if (s === 'cancelled' || s === 'declined') continue
    entrants += 1
    if (s === 'pending') {
      pending += 1
      totalEntries += entryWeight(d)
    } else if (s === 'selected') {
      selected += 1
      heldSeats += partySize(d)
    } else if (s === 'approved') confirmed += 1
    else if (s === 'expired') expired += 1
    else if (s === 'not_selected') notSelected += 1
  }
  const left = await seatsLeftNow(eventId, event)
  return {
    entrants,
    pending,
    totalEntries,
    selected,
    confirmed,
    expired,
    notSelected,
    // null = unlimited capacity: the host says how many people to draw.
    seatsAvailable: left == null ? null : Math.max(0, left - heldSeats),
    confirmHours: drawConfirmHours(event),
    closed: event?.draw_closed === true,
  }
}

/**
 * Draw winners from the pending entries. `count` caps the number of PEOPLE
 * (required when the event has no capacity); the seat budget is the seats
 * left minus the seats live picks are holding.
 */
export async function runDraw(eventId: string, event: any, actorId: string, count?: unknown) {
  if (!isDrawEvent(event)) return refuse(409, 'draw_not_enabled', 'This event does not use a draw.')
  if (event?.draw_closed === true) return refuse(409, 'draw_closed', 'This draw is closed.')
  const now = Date.now()
  const rows = await entriesOf(eventId)
  let heldSeats = 0
  for (const { d } of rows) if (selectionLive(d, now)) heldSeats += partySize(d)
  const left = await seatsLeftNow(eventId, event)
  const seatBudget = left == null ? Infinity : Math.max(0, left - heldSeats)

  const n = Math.floor(Number(count))
  const maxPeople = Number.isFinite(n) && n > 0 ? n : undefined
  if (left == null && maxPeople == null) {
    return refuse(400, 'draw_count_required', 'Say how many people to draw: this event has no seat limit.')
  }
  if (seatBudget <= 0) return refuse(409, 'no_tickets_available', 'Every seat is taken or held by a pick.')

  const pool = rows
    .filter(({ d }) => d.status === 'pending')
    .map(({ id, d }) => ({ id, weight: entryWeight(d), quantity: partySize(d) }))
  if (pool.length === 0) return refuse(409, 'draw_pool_empty', 'Nobody is left in the draw.')

  const winners = pickDrawWinners(pool, { seatBudget, maxPeople }, secureRandom)
  const runRef = adminDb.collection(DRAW_RUNS_COLLECTION).doc()
  const at = new Date(now).toISOString()
  const confirmBy = new Date(now + drawConfirmHours(event) * 3600_000).toISOString()

  const picked: Array<{ id: string; d: AttendRequestDoc }> = []
  for (const id of winners) {
    const ref = adminDb.collection(ATTEND_REQUESTS_COLLECTION).doc(id)
    // The host may have approved or declined this row by hand meanwhile.
    const doc = await adminDb.runTransaction(async (tx: any) => {
      const snap = await tx.get(ref)
      if (!snap?.exists) return null
      const d = snap.data() as AttendRequestDoc
      if (d.event_id !== eventId || d.status !== 'pending') return null
      tx.update(ref, {
        status: 'selected',
        selected_at: at,
        confirm_by: confirmBy,
        draw_run_id: runRef.id,
        last_error: null,
        updated_at: at,
      })
      return d
    })
    if (doc) picked.push({ id, d: doc })
  }

  await runRef.set({
    event_id: eventId,
    actor_id: actorId,
    at,
    algorithm: 'weighted-es-v1',
    pool_size: pool.length,
    total_weight: pool.reduce((sum, c) => sum + c.weight, 0),
    seat_budget: Number.isFinite(seatBudget) ? seatBudget : null,
    max_people: maxPeople ?? null,
    winner_ids: picked.map((p) => p.id),
    confirm_by: confirmBy,
  })

  for (const { id, d } of picked) {
    await notifyDrawSelected({
      userId: d.requester_id,
      email: d.requester_email || null,
      eventId,
      event,
      confirmBy,
      requestId: id,
    })
  }
  return { ok: true as const, runId: runRef.id, picked: picked.length, confirmBy }
}

/** The winner confirms: selected -> confirming -> approved (tickets issued). */
export async function confirmSelection(eventId: string, user: { id: string }) {
  const eventSnap = await adminDb.collection('events').doc(eventId).get()
  if (!eventSnap.exists) return refuse(404, 'event_not_found', 'Event not found')
  const event = { id: eventSnap.id, ...eventSnap.data() } as any
  const requestId = attendRequestId(eventId, user.id)
  const ref = adminDb.collection(ATTEND_REQUESTS_COLLECTION).doc(requestId)

  const claimed = await adminDb.runTransaction(async (tx: any) => {
    const snap = await tx.get(ref)
    if (!snap?.exists) return { kind: 'missing' as const }
    const d = snap.data() as AttendRequestDoc
    if (d.requester_id !== user.id) return { kind: 'missing' as const }
    if (d.status === 'approved') return { kind: 'done' as const, d }
    if (d.status !== 'selected') return { kind: 'not_selected' as const }
    if (effectiveDrawStatus(d, Date.now()) !== 'selected') return { kind: 'window' as const }
    tx.update(ref, { status: 'confirming', updated_at: new Date().toISOString() })
    return { kind: 'claimed' as const, d }
  })
  if (claimed.kind === 'missing') return refuse(404, 'request_not_found', 'You have no entry in this draw.')
  if (claimed.kind === 'done') return { ok: true as const, request: requesterView(requestId, claimed.d) }
  if (claimed.kind === 'not_selected') return refuse(409, 'draw_not_picked', 'You were not picked in this draw.')
  if (claimed.kind === 'window') return refuse(409, 'draw_window_passed', 'Your time to confirm has passed.')
  const d = claimed.d

  const issued = await issueRequestTickets(eventId, event, requestId, d)
  if (!issued.ok) {
    // Still theirs until the window ends: put it back so they can retry.
    await ref
      .update({ status: 'selected', last_error: issued.code, updated_at: new Date().toISOString() })
      .catch(() => undefined)
    return issued
  }
  const now = new Date().toISOString()
  await ref.update({
    status: 'approved',
    ticket_ids: issued.ticketIds,
    decided_at: now,
    decided_by: 'draw',
    updated_at: now,
    last_error: null,
    ...(issued.existing ? { already_held: true } : {}),
  })
  await notifyDrawConfirmed({
    userId: d.requester_id,
    eventId,
    event,
    quantity: issued.ticketIds.length || partySize(d),
    requestId,
  })
  return { ok: true as const, request: requesterView(requestId, { ...d, status: 'approved', decided_at: now }) }
}

/** The host is done drawing: everyone still waiting is told, and entries close. */
export async function closeDraw(eventId: string, event: any, actorId: string) {
  if (!isDrawEvent(event)) return refuse(409, 'draw_not_enabled', 'This event does not use a draw.')
  const at = new Date().toISOString()
  // Server-only field (firestore.rules): the composers cannot reopen it.
  await adminDb.collection('events').doc(eventId).update({ draw_closed: true, draw_closed_at: at, draw_closed_by: actorId })
  const rows = await entriesOf(eventId)
  let closed = 0
  for (const { id, ref } of rows) {
    const d = await adminDb.runTransaction(async (tx: any) => {
      const snap = await tx.get(ref)
      if (!snap?.exists) return null
      const doc = snap.data() as AttendRequestDoc
      if (doc.status !== 'pending') return null
      tx.update(ref, { status: 'not_selected', decided_at: at, decided_by: actorId, updated_at: at })
      return doc
    })
    if (!d) continue
    closed += 1
    await notifyDrawNotSelected({ userId: d.requester_id, eventId, event, requestId: id })
  }
  return { ok: true as const, notSelected: closed }
}

/**
 * Picks whose window passed become `expired` (inventory-sweep cron, every 2
 * minutes). Never throws.
 */
export async function expireDrawSelections(now: number = Date.now()) {
  let expired = 0
  try {
    const snap = await adminDb.collection(ATTEND_REQUESTS_COLLECTION).where('status', '==', 'selected').get()
    const events = new Map<string, any>()
    for (const doc of snap?.docs || []) {
      const d = doc.data() as AttendRequestDoc
      if (effectiveDrawStatus(d, now) !== 'expired') continue
      const moved = await adminDb.runTransaction(async (tx: any) => {
        const fresh = await tx.get(doc.ref)
        if (!fresh?.exists) return false
        const cur = fresh.data() as AttendRequestDoc
        if (cur.status !== 'selected' || effectiveDrawStatus(cur, now) !== 'expired') return false
        tx.update(doc.ref, { status: 'expired', updated_at: new Date(now).toISOString() })
        return true
      })
      if (!moved) continue
      expired += 1
      if (!events.has(d.event_id)) {
        const e = await adminDb.collection('events').doc(d.event_id).get()
        events.set(d.event_id, e.exists ? { id: e.id, ...e.data() } : null)
      }
      await notifyDrawExpired({ userId: d.requester_id, eventId: d.event_id, event: events.get(d.event_id), requestId: doc.id })
    }
  } catch (error) {
    console.error('[draws] expiry sweep failed', (error as any)?.message)
  }
  return { expired }
}

