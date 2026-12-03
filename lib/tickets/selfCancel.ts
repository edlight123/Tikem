/**
 * A ticket holder cancels their OWN ticket (owner decision, 2026-11-27): the
 * app's ticket detail and the web ticket page, while the refund policy the
 * ticket was sold under allows (lib/tickets/refundPolicy.ts, snapshotted on the
 * ticket at purchase).
 *
 * This replaces "ask the organizer" for cancellations INSIDE the policy. The
 * request flow (lib/tickets/refundRequest.ts, never automatic) stays for
 * everything else: a buyer who wants an exception still asks.
 *
 *   quoteSelfCancel   pure: may this holder cancel now, and what comes back
 *   selfCancelTicket  does it, once:
 *     - free / RSVP          the ticket is voided ('cancelled') in a transaction,
 *                            its seat goes back to inventory
 *     - paid, nothing back   (past the deadline, or "no refunds") voided in a
 *                            transaction as
 *                            a refund of 0: status 'refunded', refund_amount 0,
 *                            refund_face_amount 0, so every payout engine keeps
 *                            the whole sale with the organizer, and the seat
 *                            goes back on sale
 *     - paid, money back     lib/tickets/refundExecution.refundTicket with reason
 *                            'attendee_cancel': the same claim, coverage gate,
 *                            country gate, Stripe idempotency key, exact
 *                            transfer reversal of the organizer's share on a
 *                            destination charge (lib/tickets/transferReversal), seat
 *                            return, promoter reversal and organizer-debt sync
 *                            as every other refund. The amount is re-decided
 *                            inside the claim and must equal the quote the
 *                            holder confirmed ('quote_changed' otherwise).
 *
 * TIKÈM RAILS. Money goes back automatically only on a Stripe card sale (a
 * Connect destination charge in US/CA/FR, or a Haiti card sale on Tikèm's own
 * Stripe account, funds_rail 'stripe_platform', where no transfer is ever
 * reversed). MonCash / NatCash / SogePay have no refund API: refundTicket voids
 * the ticket and queues the payout in manual_refund_queue for the team to send
 * by hand, and the seat goes back at once. Never reported as "refunded": the
 * outcome is 'queued' and the copy says the refund is sent by hand. Cash sales
 * (pay at the door, printed tickets, funds_rail 'cash') are not cancellable
 * here: the organizer holds that money, so the holder asks them instead.
 *
 *   Then, best-effort: the waitlist is offered the freed seat
 *   (lib/waitlist.notifyWaitlistForEvent), the holder gets a receipt by email
 *   and in the app, and the organizer is told.
 *
 * Idempotent: the ticket can leave the live state only once (the transaction /
 * refund claim re-reads it), so a double tap or a retry gets 'not_live' /
 * 'refund_in_progress' and moves nothing twice.
 */
import { adminDb } from '@/lib/firebase/admin'
import { isLiveTicketStatus } from '@/lib/tickets/status'
import { planTicketRefund, IN_FLIGHT_REFUND_STATUSES } from '@/lib/tickets/refundPlan'
import {
  validateRefundPolicy,
  refundPercentAt,
  refundSchedule,
  type RefundPolicy,
  type RefundStep,
} from '@/lib/tickets/refundPolicy'
import { selfCancelTerms, type SelfCancelTerms } from '@/lib/tickets/selfCancelTerms'
import { refundFeeFields, refundTicket, resolveBuyerContact } from '@/lib/tickets/refundExecution'
import { returnSeatForRefundedTicket } from '@/lib/tickets/seatReturn'

export type SelfCancelRefusal =
  | 'not_found'
  | 'not_live'
  | 'checked_in'
  | 'event_started'
  | 'event_cancelled'
  | 'refund_in_progress'
  /** A ticket that changed hands: its money went to the original buyer's card. */
  | 'transferred'
  /** Pay at the door, or a paid rail the plan cannot price: ask the organizer. */
  | 'not_cancellable'

export type SelfCancelQuote =
  | { ok: true; kind: 'free'; eventStartsAt: string | null }
  | {
      ok: true
      kind: 'paid'
      terms: SelfCancelTerms
      /** 'card': Stripe sends it back; 'manual': mobile money, sent by hand by the team. */
      rail: SelfCancelRail
      /** The policy this ticket was sold under. */
      policy: RefundPolicy
      schedule: RefundStep[]
      eventStartsAt: string | null
      timezone: string | null
    }
  | { ok: false; code: SelfCancelRefusal }

/** How the money goes back: by Stripe automatically, or by hand (mobile money). */
export type SelfCancelRail = 'card' | 'manual'

const FREE_METHODS = new Set(['free', 'comp', 'complimentary', 'rsvp'])

function toMs(v: any): number | null {
  if (!v) return null
  if (typeof v?.toDate === 'function') return v.toDate().getTime()
  if (typeof v?._seconds === 'number') return v._seconds * 1000
  if (typeof v?.seconds === 'number') return v.seconds * 1000
  const ms = new Date(v).getTime()
  return Number.isFinite(ms) ? ms : null
}

export function eventStartMs(event: Record<string, any> | null, ticket: Record<string, any>): number | null {
  return toMs(event?.start_datetime) ?? toMs(ticket?.start_datetime) ?? toMs(ticket?.event_date)
}

/**
 * The policy a ticket was sold under: its snapshot. A ticket issued before
 * snapshots existed falls back to the event's CURRENT policy, and only when
 * the organizer actually set one; never the permissive default its buyer was
 * never shown. Null: no terms to cancel under (the holder asks the organizer).
 */
export function ticketRefundPolicy(ticket: Record<string, any>, event?: Record<string, any> | null): RefundPolicy | null {
  const own = validateRefundPolicy(ticket?.refund_policy)
  if (own.ok) return own.policy
  // Sold with no policy ('unset' marker, or null / anything else stored): final.
  // A policy the organizer adds later never applies to an old sale.
  if (ticket && ticket.refund_policy !== undefined) return null
  // Legacy: no refund_policy field at all (sold before snapshots existed).
  const current = validateRefundPolicy(event?.refund_policy)
  return current.ok ? current.policy : null
}

/** Cash in the organizer's hand: Tikèm cannot send it back. */
function isCashTicket(ticket: Record<string, any>): boolean {
  const method = String(ticket?.payment_method ?? '').toLowerCase().trim()
  const rail = String(ticket?.funds_rail ?? '').toLowerCase().trim()
  return method === 'pay_at_door' || method === 'physical' || method === 'cash' || rail === 'cash' || String(ticket?.source || '') === 'physical'
}

export function ownsTicket(ticket: Record<string, any>, userId: string): boolean {
  const uid = String(userId || '')
  return Boolean(uid) && (String(ticket?.attendee_id || '') === uid || String(ticket?.user_id || '') === uid)
}

function isFreeTicket(ticket: Record<string, any>): boolean {
  const method = String(ticket?.payment_method ?? '').toLowerCase().trim()
  const price = Number(ticket?.price_paid ?? ticket?.price ?? 0) || 0
  const charged = Number(ticket?.charged_amount ?? 0) || 0
  return FREE_METHODS.has(method) || String(ticket?.source || '') === 'comp' || (price <= 0 && charged <= 0)
}

/**
 * May this holder cancel this ticket at `nowMs`, and what comes back? Pure.
 * Ownership is the caller's check (it decides "not found" vs "not yours").
 */
export function quoteSelfCancel(
  ticket: Record<string, any>,
  event: Record<string, any> | null,
  opts: { nowMs: number }
): SelfCancelQuote {
  if (!ticket) return { ok: false, code: 'not_found' }
  if (String(event?.status || '').toLowerCase() === 'cancelled') return { ok: false, code: 'event_cancelled' }
  const refundStatus = String(ticket.refund_status ?? '').toLowerCase().trim()
  if (IN_FLIGHT_REFUND_STATUSES.has(refundStatus) || refundStatus === 'requested') {
    return { ok: false, code: 'refund_in_progress' }
  }
  if (!isLiveTicketStatus(ticket.status)) return { ok: false, code: 'not_live' }
  if (ticket.checked_in === true || ticket.checked_in_at) return { ok: false, code: 'checked_in' }
  const startMs = eventStartMs(event, ticket)
  if (startMs !== null && opts.nowMs >= startMs) return { ok: false, code: 'event_started' }
  const startsAt = startMs !== null ? new Date(startMs).toISOString() : null

  // Cash first: a printed or door ticket records price_paid 0 but was paid in cash.
  if (isCashTicket(ticket)) return { ok: false, code: 'not_cancellable' }
  if (isFreeTicket(ticket)) return { ok: true, kind: 'free', eventStartsAt: startsAt }
  if (Number(ticket.transfer_count || 0) > 0) return { ok: false, code: 'transferred' }

  // The same plan every refund uses, with the service fee kept.
  const plan = planTicketRefund(ticket, { includeServiceFee: false })
  if (!plan.eligible) {
    return { ok: false, code: plan.reason === 'refund_in_progress' || plan.reason === 'already_refunded' ? 'refund_in_progress' : 'not_cancellable' }
  }
  const policy = ticketRefundPolicy(ticket, event)
  if (!policy) return { ok: false, code: 'not_cancellable' }
  const percent = refundPercentAt(policy, startMs, opts.nowMs)
  const terms = selfCancelTerms({ ticket, base: plan.amount, currency: plan.currency, percent })
  return {
    ok: true,
    kind: 'paid',
    terms,
    rail: plan.rail === 'manual' ? 'manual' : 'card',
    policy,
    schedule: refundSchedule(policy, startMs),
    eventStartsAt: startsAt,
    timezone: typeof event?.timezone === 'string' ? event.timezone : null,
  }
}

export async function loadSelfCancelContext(ticketId: string): Promise<{
  ticket: Record<string, any> | null
  event: Record<string, any> | null
}> {
  if (!ticketId || ticketId.includes('/')) return { ticket: null, event: null }
  const snap = await adminDb.collection('tickets').doc(ticketId).get()
  if (!snap.exists) return { ticket: null, event: null }
  const ticket = { id: snap.id, ...((snap.data() as any) ?? {}) }
  const eventId = String(ticket.event_id || ticket.eventId || '')
  const eventSnap = eventId ? await adminDb.collection('events').doc(eventId).get() : null
  const event = eventSnap?.exists ? { id: eventSnap.id, ...((eventSnap.data() as any) ?? {}) } : null
  return { ticket, event }
}

export type SelfCancelResult =
  | {
      ok: true
      /**
       * cancelled: free ticket; refunded: Stripe accepted the refund (or 0 was due);
       * queued: mobile money, the team sends it by hand; review: an admin decides first.
       */
      outcome: 'cancelled' | 'refunded' | 'queued' | 'review'
      ticketId: string
      amount: number
      currency: string | null
      rail?: SelfCancelRail
    }
  | { ok: false; code: SelfCancelRefusal | 'quote_changed' | 'failed'; quote?: SelfCancelQuote; error?: string }

export async function selfCancelTicket(input: {
  ticketId: string
  userId: string
  /** The refund the holder confirmed (null/undefined for a free ticket). */
  expectedAmount?: number | null
  nowMs?: number
}): Promise<SelfCancelResult> {
  const nowMs = input.nowMs ?? Date.now()
  const ctx = await loadSelfCancelContext(input.ticketId)
  // Same answer for "missing" and "not yours", so ids can't be probed.
  if (!ctx.ticket || !ownsTicket(ctx.ticket, input.userId)) return { ok: false, code: 'not_found' }
  const quote = quoteSelfCancel(ctx.ticket, ctx.event, { nowMs })
  if (!quote.ok) return { ok: false, code: quote.code, quote }
  const ticketId = String(ctx.ticket.id)
  const eventId = String(ctx.event?.id || ctx.ticket.event_id || '')

  let result: SelfCancelResult
  if (quote.kind === 'free') {
    result = await voidTicket(ticketId, input.userId, ctx.event, nowMs, null)
  } else {
    const expected = typeof input.expectedAmount === 'number' && Number.isFinite(input.expectedAmount) ? input.expectedAmount : null
    if (expected !== null && Math.abs(quote.terms.amount - expected) > 0.005) {
      return { ok: false, code: 'quote_changed', quote }
    }
    if (quote.terms.amount <= 0) {
      result = await voidTicket(ticketId, input.userId, ctx.event, nowMs, expected)
    } else {
      const res = await refundTicket(ticketId, {
        reason: 'attendee_cancel',
        actorId: input.userId,
        event: {
          id: eventId,
          title: ctx.event?.title ?? null,
          organizer_id: ctx.event?.organizer_id ?? null,
          country: ctx.event?.country ?? null,
        },
        onFailure: 'release',
        // The ticket keeps any buyer words; the cause goes in refund_source.
        keepRefundReason: true,
        selfCancel: { percent: quote.terms.percent, expectedAmount: quote.terms.amount },
      })
      const rail = quote.rail
      if (res.outcome === 'refunded') {
        result = { ok: true, outcome: 'refunded', ticketId, amount: res.amount, currency: res.currency, rail }
      } else if (res.outcome === 'queued') {
        // Mobile money: voided and queued for the team. The seat is free now.
        await returnSeatForRefundedTicket(ticketId, { logPrefix: '[self-cancel]' })
        result = { ok: true, outcome: 'queued', ticketId, amount: res.amount, currency: res.currency, rail }
      } else if (res.outcome === 'admin_review') {
        result = { ok: true, outcome: 'review', ticketId, amount: res.amount, currency: res.currency, rail }
      } else if (res.outcome === 'skipped') {
        result = {
          ok: false,
          code: res.reason === 'checked_in' ? 'checked_in' : res.reason === 'free' ? 'not_cancellable' : 'refund_in_progress',
        }
      } else if (res.error === 'quote_changed') {
        const fresh = await loadSelfCancelContext(ticketId)
        result = {
          ok: false,
          code: 'quote_changed',
          quote: fresh.ticket ? quoteSelfCancel(fresh.ticket, fresh.event, { nowMs: Date.now() }) : undefined,
        }
      } else {
        result = { ok: false, code: 'failed', error: res.error }
      }
    }
  }

  if (result.ok) {
    // A review holds the ticket (it still admits nobody) but the seat is not
    // back yet: the waitlist hears about it when the review is approved.
    if (result.outcome !== 'review' && eventId) await offerSeatToWaitlist(eventId)
    await notifySelfCancel({ ticket: ctx.ticket, event: ctx.event, result, quote }).catch((e) =>
      console.error('[self-cancel] notify failed', { ticketId, message: e?.message })
    )
  }
  return result
}

/**
 * Free tickets, and paid ones with nothing to refund: one transaction takes the
 * ticket out of the live state (and re-checks everything the quote checked),
 * then the seat goes back exactly once (seatReturn's own stamp).
 */
async function voidTicket(
  ticketId: string,
  userId: string,
  event: Record<string, any> | null,
  nowMs: number,
  expectedAmount: number | null
): Promise<SelfCancelResult> {
  const ref = adminDb.collection('tickets').doc(ticketId)
  const nowIso = new Date(nowMs).toISOString()
  let done: { kind: 'free' | 'paid'; currency: string | null }
  try {
    done = await adminDb.runTransaction(async (tx: any): Promise<{ kind: 'free' | 'paid'; currency: string | null }> => {
      const snap = await tx.get(ref)
      const data = snap.exists ? ((snap.data() as any) ?? {}) : null
      if (!data || !ownsTicket(data, userId)) throw new SelfCancelAbort('not_found')
      const q = quoteSelfCancel(data, event, { nowMs })
      if (!q.ok) throw new SelfCancelAbort(q.code)
      if (q.kind === 'free') {
        tx.set(
          ref,
          {
            status: 'cancelled',
            cancelled_at: nowIso,
            cancelled_by: userId,
            cancel_reason: 'attendee_cancelled',
            cancelled_by_attendee: true,
            updated_at: nowIso,
          },
          { merge: true }
        )
        return { kind: 'free', currency: null }
      }
      // Paid with nothing back: the quote must still say 0 (and match what was confirmed).
      if (q.terms.amount > 0 || (expectedAmount !== null && expectedAmount > 0.005)) throw new SelfCancelAbort('quote_changed')
      const plan = planTicketRefund(data, { includeServiceFee: false })
      const fee = plan.eligible ? refundFeeFields(plan) : { refund_fee_policy: 'retained' as const, refunded_fee_minor: 0, fee_retained_minor: 0 }
      tx.set(
        ref,
        {
          status: 'refunded',
          refund_status: 'approved',
          refund_amount: 0,
          refund_currency: q.terms.currency,
          // Nothing leaves the organizer: they keep the whole sale.
          refund_face_amount: 0,
          refund_addons_face_amount: 0,
          refund_fee_policy: 'retained',
          refunded_fee_minor: 0,
          fee_retained_minor: fee.fee_retained_minor,
          refund_source: 'attendee_cancel',
          self_cancel_terms: q.terms,
          refund_id: null,
          refunded_by: userId,
          refund_processed_at: nowIso,
          cancelled_at: nowIso,
          cancelled_by: userId,
          cancelled_by_attendee: true,
          updated_at: nowIso,
        },
        { merge: true }
      )
      return { kind: 'paid', currency: q.terms.currency }
    })
  } catch (e: any) {
    if (e instanceof SelfCancelAbort) return { ok: false, code: e.code }
    return { ok: false, code: 'failed', error: e?.message || 'cancel_failed' }
  }
  await returnSeatForRefundedTicket(ticketId, { logPrefix: '[self-cancel]' })
  return { ok: true, outcome: done.kind === 'free' ? 'cancelled' : 'refunded', ticketId, amount: 0, currency: done.currency }
}

class SelfCancelAbort extends Error {
  constructor(public code: SelfCancelRefusal | 'quote_changed') {
    super(code)
  }
}

async function offerSeatToWaitlist(eventId: string): Promise<void> {
  try {
    const { notifyWaitlistForEvent } = await import('@/lib/waitlist')
    await notifyWaitlistForEvent(eventId)
  } catch (e: any) {
    // The inventory sweep offers it within minutes anyway (lib/waitlist sweepWaitlists).
    console.warn('[self-cancel] waitlist offer failed', { eventId, message: e?.message })
  }
}

async function notifySelfCancel(input: {
  ticket: Record<string, any>
  event: Record<string, any> | null
  result: Extract<SelfCancelResult, { ok: true }>
  quote: Extract<SelfCancelQuote, { ok: true }>
}): Promise<void> {
  const { ticket, event, result } = input
  const { sendSelfCancelEmails } = await import('@/lib/email-templates/selfCancel')
  const buyer = await resolveBuyerContact(ticket)
  await sendSelfCancelEmails({ ticket, event, result, buyer })
}
