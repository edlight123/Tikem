import { adminDb } from '@/lib/firebase/admin'
import { reverseTransferShare, TRANSFER_REVERSAL_KEY_PREFIX } from '@/lib/refunds'

/**
 * The organizer's EXACT share of a refund that keeps Tikèm's fee, pulled back
 * from their connected account (destination charges only).
 *
 * WHY. A refund with `reverse_transfer: true` reverses the transfer in
 * proportion to refund / charge. A self-cancellation or an organizer's refund
 * returns the ticket price and keeps Tikèm's service fee, so the refund is
 * smaller than the charge and the proportional reversal pulls back LESS than
 * the face share the organizer owes: Tikèm's balance paid the difference.
 * So those refunds go out WITHOUT reverse_transfer, and this reverses exactly
 * the organizer's share (lib/tickets/refundExecution.ts):
 *
 *   $100 ticket + $10 Tikèm fee, holder cancels at 100%: the buyer gets $100,
 *   the organizer gives back $100, Tikèm keeps its $10 and absorbs Stripe's
 *   cost. At 50%: $50 back, $50 from the organizer.
 *
 * Full refunds (event cancelled, admin 'event changed') keep reverse_transfer +
 * refund_application_fee: the whole charge goes back, so the proportional
 * reversal IS the whole transfer, which is exact.
 *
 * RECOVERY. The refund has already moved money when this runs, so a reversal
 * that fails never undoes anything. `transfer_reversals/{ticketId}` is written
 * as 'needs_reversal' BEFORE Stripe is asked (a crash in between leaves it
 * pending, not lost), then settled to 'reversed'. A pending one is retried by
 * the payout release cron (resumePendingTransferReversals) and listed for the
 * admins at /admin/money/refunds, where it can be retried by hand. The
 * ticket is already 'refunded' with its refund_face_amount, so every payout
 * engine treats the face share as owed whether or not it has been pulled back.
 *
 * IDEMPOTENT. A reversal already 'reversed' is never sent again; Stripe is
 * asked with a key derived from the ticket id and the failure count, and
 * reverseTransferShare first looks for a reversal carrying this ticket's id.
 */

export const TRANSFER_REVERSALS = 'transfer_reversals'

export type TransferReversalStatus = 'needs_reversal' | 'reversed'

export type TransferReversalRecord = {
  ticket_id: string
  payment_intent_id: string
  refund_id: string | null
  event_id: string | null
  organizer_id: string | null
  reason: string | null
  /** The organizer's exact share, charged currency minor units. */
  amount_minor: number
  currency: string
  status: TransferReversalStatus
  transfer_id: string | null
  reversal_id: string | null
  /** What Stripe actually reversed (less than amount_minor only when the transfer had less left). */
  reversed_minor: number | null
  /** amount_minor − reversed_minor when the transfer had less left: for an admin to settle. */
  shortfall_minor: number
  failures: number
  last_error: string | null
  created_at: string
  updated_at: string
  reversed_at: string | null
}

/** The ticket fields that mirror the reversal (the refund doc is the ticket). */
export function reversalTicketFields(rec: Pick<
  TransferReversalRecord,
  'status' | 'transfer_id' | 'reversal_id' | 'amount_minor' | 'reversed_minor' | 'last_error'
>): Record<string, any> {
  return {
    refund_reversal_status: rec.status,
    refund_transfer_id: rec.transfer_id,
    refund_reversal_id: rec.reversal_id,
    refund_reversal_amount_minor: rec.amount_minor,
    refund_reversed_minor: rec.reversed_minor,
    refund_reversal_error: rec.last_error,
  }
}

/**
 * The organizer's share of a fee-kept refund in the CHARGED currency, minor
 * units. Same currency as the event: exactly the face (and add-ons) given back.
 * Otherwise (a USD card charge for an HTG event) the refund amount itself,
 * which for a fee-kept refund is that same face share in the charged currency.
 */
export function organizerShareChargedMinor(input: {
  ticket: Record<string, any>
  refundAmount: number
  refundCurrency: string
  faceAmount: number
  addOnsFaceAmount: number
}): number {
  const eventCurrency = String(input.ticket?.original_currency ?? input.ticket?.currency ?? '').toUpperCase().trim()
  if (eventCurrency && eventCurrency === String(input.refundCurrency || '').toUpperCase()) {
    return Math.max(0, Math.round((Number(input.faceAmount) || 0) * 100) + Math.round((Number(input.addOnsFaceAmount) || 0) * 100))
  }
  return Math.max(0, Math.round((Number(input.refundAmount) || 0) * 100))
}

/**
 * Pull back the organizer's share for a ticket whose refund Stripe accepted.
 * Never throws: returns the record as it stands (status 'reversed' or
 * 'needs_reversal').
 */
export async function reverseOrganizerShare(input: {
  ticketId: string
  paymentIntentId: string
  refundId: string | null
  amountMinor: number
  currency: string
  eventId?: string | null
  organizerId?: string | null
  reason?: string | null
}): Promise<TransferReversalRecord> {
  const ref = adminDb.collection(TRANSFER_REVERSALS).doc(input.ticketId)
  const nowIso = new Date().toISOString()
  let rec: TransferReversalRecord | null = null
  try {
    const snap = await ref.get()
    if (snap.exists) rec = (snap.data() as TransferReversalRecord) ?? null
  } catch {
    rec = null
  }
  if (rec?.status === 'reversed') return rec
  if (!rec) {
    rec = {
      ticket_id: input.ticketId,
      payment_intent_id: input.paymentIntentId,
      refund_id: input.refundId,
      event_id: input.eventId ?? null,
      organizer_id: input.organizerId ?? null,
      reason: input.reason ?? null,
      amount_minor: Math.max(0, Math.round(input.amountMinor)),
      currency: String(input.currency || '').toUpperCase(),
      status: 'needs_reversal',
      transfer_id: null,
      reversal_id: null,
      reversed_minor: null,
      shortfall_minor: 0,
      failures: 0,
      last_error: null,
      created_at: nowIso,
      updated_at: nowIso,
      reversed_at: null,
    }
    // Pending BEFORE Stripe is asked: a crash past this point is retried, not lost.
    await ref.set(rec, { merge: true }).catch((e: any) =>
      console.error('[refund] could not record the pending reversal', { ticketId: input.ticketId, message: e?.message })
    )
  }
  return attemptReversal(ref, rec)
}

async function attemptReversal(ref: any, rec: TransferReversalRecord): Promise<TransferReversalRecord> {
  const nowIso = new Date().toISOString()
  const res = await reverseTransferShare({
    paymentIntentId: rec.payment_intent_id,
    amountMinor: rec.amount_minor,
    currency: rec.currency,
    ticketId: rec.ticket_id,
    idempotencyKey: `${TRANSFER_REVERSAL_KEY_PREFIX}${rec.ticket_id}-${rec.failures || 0}`,
    metadata: {
      tikra_refund_id: rec.refund_id || '',
      tikra_event_id: rec.event_id || '',
      tikra_reason: rec.reason || '',
    },
  }).catch((e: any) => ({ success: false as const, error: String(e?.message || e), transferId: null }))
  const next: TransferReversalRecord = res.success
    ? {
        ...rec,
        status: 'reversed',
        transfer_id: res.transferId,
        reversal_id: res.reversalId,
        reversed_minor: res.amountMinor,
        shortfall_minor: Math.max(0, rec.amount_minor - res.amountMinor),
        last_error: null,
        updated_at: nowIso,
        reversed_at: nowIso,
      }
    : {
        ...rec,
        status: 'needs_reversal',
        transfer_id: res.transferId ?? rec.transfer_id,
        failures: (rec.failures || 0) + 1,
        last_error: res.error,
        updated_at: nowIso,
      }
  if (res.success && next.shortfall_minor > 0) {
    console.warn('[refund] transfer had less left than the organizer share', {
      ticketId: rec.ticket_id,
      wantedMinor: rec.amount_minor,
      reversedMinor: res.amountMinor,
    })
  }
  await ref.set(next, { merge: true }).catch((e: any) =>
    console.error('[refund] could not record the reversal outcome', { ticketId: rec.ticket_id, status: next.status, message: e?.message })
  )
  return next
}

/** Retry one pending reversal and mirror the outcome onto the ticket. */
export async function retryTransferReversal(ticketId: string): Promise<TransferReversalRecord | null> {
  if (!ticketId || ticketId.includes('/')) return null
  const ref = adminDb.collection(TRANSFER_REVERSALS).doc(ticketId)
  const snap = await ref.get()
  if (!snap.exists) return null
  const rec = snap.data() as TransferReversalRecord
  if (rec.status === 'reversed') return rec
  const next = await attemptReversal(ref, rec)
  await adminDb
    .collection('tickets')
    .doc(ticketId)
    .set({ ...reversalTicketFields(next), updated_at: new Date().toISOString() }, { merge: true })
    .catch((e: any) => console.error('[refund] could not mirror the reversal on the ticket', { ticketId, message: e?.message }))
  return next
}

/**
 * Retry every pending reversal (the payout release cron runs this before it
 * decides any release). Bounded per run; never throws.
 */
export async function resumePendingTransferReversals(opts: { limit?: number } = {}): Promise<{
  attempted: number
  reversed: number
  stillPending: number
}> {
  const out = { attempted: 0, reversed: 0, stillPending: 0 }
  let docs: any[] = []
  try {
    const snap = await adminDb.collection(TRANSFER_REVERSALS).where('status', '==', 'needs_reversal').limit(opts.limit ?? 50).get()
    docs = snap.docs as any[]
  } catch (e: any) {
    console.error('[refund] pending reversals could not be listed', e?.message)
    return out
  }
  for (const d of docs.slice(0, opts.limit ?? 50)) {
    out.attempted += 1
    const next = await retryTransferReversal(String(d.id)).catch(() => null)
    if (next?.status === 'reversed') out.reversed += 1
    else out.stillPending += 1
  }
  return out
}

export type PendingReversalItem = {
  ticketId: string
  eventId: string | null
  amountMinor: number
  currency: string
  refundId: string | null
  transferId: string | null
  failures: number
  error: string | null
  reason: string | null
  createdAt: string | null
}

/** For the admins (/admin/money/refunds): reversals still owed by an organizer. */
export async function listPendingTransferReversals(): Promise<PendingReversalItem[]> {
  const snap = await adminDb.collection(TRANSFER_REVERSALS).where('status', '==', 'needs_reversal').get()
  return (snap.docs as any[])
    .map((d) => {
      const r = (d.data() || {}) as Partial<TransferReversalRecord>
      return {
        ticketId: String(r.ticket_id || d.id),
        eventId: r.event_id ?? null,
        amountMinor: Number(r.amount_minor) || 0,
        currency: String(r.currency || 'USD'),
        refundId: r.refund_id ?? null,
        transferId: r.transfer_id ?? null,
        failures: Number(r.failures) || 0,
        error: r.last_error ?? null,
        reason: r.reason ?? null,
        createdAt: r.created_at ?? null,
      }
    })
    .sort((a, b) => String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
}
