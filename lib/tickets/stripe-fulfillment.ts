/**
 * Stripe order fulfilment — the ONE path that turns a paid Stripe order into
 * tickets, inventory, earnings, promo/promoter bookkeeping and notifications.
 *
 * Called by:
 *  - the Stripe webhook (checkout.session.completed, payment_intent.succeeded)
 *  - the client "confirm payment" route (/api/tickets/create-from-payment)
 *
 * Before this module the two paths each carried their own copy of the pipeline
 * and drifted: the client path never booked earnings or withheld the promoter's
 * commission, and both could issue a second set of tickets when a claim was
 * released (or went stale) after some writes had already landed.
 *
 * EXACTLY-ONCE, RESUMABLY
 * -----------------------
 * Every order gets a ledger doc in `stripe_orders/{paymentId}`. Each side effect
 * is a named STEP recorded on it, so a retry (Stripe redelivery, a stale claim,
 * the other path) resumes where the last attempt stopped instead of starting over:
 *
 *  - inventory   reserved once; a second runner seeing it in flight backs off
 *  - tickets     ids are deterministic per (payment, index) and ALL of them are
 *                written in one transaction together with the ledger's
 *                `tickets_issued_at`, so an order is either fully issued or not at
 *                all, and re-running never creates a second set
 *  - promo / promoter / earnings
 *                money bookkeeping is AT MOST once: a step that started but never
 *                recorded completion (a crash mid-step) is NOT re-run — it is
 *                flagged `needs_reconcile` for an admin instead of double counting
 *  - attribution / guest attach
 *                idempotent on their own, so a stale one is simply re-run
 *  - notify      at most once (a buyer should not get the email twice)
 *
 * A step that THROWS is cleared (nothing was recorded) and the order reports
 * `partial`, so the caller fails the request and Stripe's retry finishes the job.
 *
 * AUTOMATIC REFUNDS
 * -----------------
 * When the event sold out between payment and fulfilment the buyer is refunded
 * through lib/refunds (reverse_transfer + refund_application_fee on a destination
 * charge, idempotency key per PaymentIntent). A refund that fails is recorded on
 * the ledger as `needs_refund` + `refund_error`, the order is NOT marked done, and
 * every retry re-attempts the refund (never re-checks capacity: once an order is
 * headed for a refund it stays headed for one).
 */

import { grantTicketHolderRead } from '@/lib/events/private-access'
import { PENDING_HOLDER_NAMES_COLLECTION, PENDING_HOLDER_NAMES_METADATA_KEY, holderNameQueue, readHolderNames } from '@/lib/tickets/holder-names'
import { createHmac } from 'node:crypto'
import { adminDb } from '@/lib/firebase/admin'
import { addTicketToEarnings } from '@/lib/earnings'
import { sendTicketConfirmation } from '@/lib/tickets/confirmation'
import { loadReceipt } from '@/lib/receipts/receipt-server'
import { createNotification, notifyOrganizerTicketSale, notifyTicketPurchase } from '@/lib/notifications/helpers'
import { sendEmail } from '@/lib/email'
import { resolveEmailLang } from '@/lib/email-kit/recipient'
import type { EmailLang } from '@/lib/email-kit/i18n'
import { onSaleCompleted } from '@/lib/notifications/campaigns'
import { promoBuyerKey, redeemPromoInTransaction } from '@/lib/promo-codes'
import { recordPromoterSale } from '@/lib/promoters'
import { attributionFromStripeMetadata, ticketAttributionFields } from '@/lib/attribution'
import { recordAttributedSale } from '@/lib/tracking-links'
import { recordInvitePurchase } from '@/lib/invites/server'
import { attachTicketsToGuestOrder } from '@/lib/guest/identity'
import type { GuestOrderRecipient } from '@/lib/guest/checkout'
import { buildTierSoldIncrements, convertSeatHold } from '@/lib/tickets/inventory'
import { releaseSeatHold } from '@/lib/tickets/seatHolds'
import { returnSeatForRefundedTicket } from '@/lib/tickets/seatReturn'
import { isDestinationCharge, processStripeRefund } from '@/lib/refunds'
import { reversePromoterCommission } from '@/lib/tickets/refundExecution'
import { refundFaceAmount } from '@/lib/tickets/refundPlan'
import { decodeRefundPolicyStamp, refundPolicyStamp } from '@/lib/tickets/refundPolicy'
import { NO_END_TIME_SALES_GRACE_MS, parseTicketQuantity } from '@/lib/tickets/purchasable'
import { decodeCardOrderLines, type CardOrderLine } from '@/lib/checkout/card-order-lines'
import { recordFreeClaimTickets, releaseUnusedFreeClaimForOrder, takeFreeClaimForOrder } from '@/lib/tickets/free-claim-policy'
import {
  addOnFaceCents,
  addOnIncrements,
  addOnLabel,
  decodeAddOnLines,
  purchasedAddOnsFor,
  type PurchasedAddOn,
} from '@/lib/addons/addOns'
import { attachPendingAnswers, PENDING_ANSWERS_METADATA_KEY } from '@/lib/registration-questions/server'

export const STRIPE_ORDERS_COLLECTION = 'stripe_orders'

/** An inventory step "in flight" longer than this is assumed to have crashed. */
const INVENTORY_STALE_MS = 10 * 60 * 1000
/** Any other step "in flight" longer than this is assumed to have crashed. */
const STEP_STALE_MS = 5 * 60 * 1000

/** Currencies an event can be listed in. Anything else is treated as USD. */
const EVENT_CURRENCIES = new Set(['HTG', 'USD', 'CAD', 'EUR'])

export function normalizeEventCurrency(raw: unknown): 'HTG' | 'USD' | 'CAD' | 'EUR' {
  const upper = String(raw ?? '').trim().toUpperCase()
  return (EVENT_CURRENCIES.has(upper) ? upper : 'USD') as 'HTG' | 'USD' | 'CAD' | 'EUR'
}

export interface StripeOrderInput {
  source: 'checkout_session' | 'payment_intent' | 'client_confirm'
  /**
   * The payment reference stamped on every ticket (`payment_id`) and the ledger
   * key: the PaymentIntent id, or the Checkout Session id when a hosted session
   * somehow has no PaymentIntent.
   */
  paymentId: string
  /** The PaymentIntent to refund against; null when there is none. */
  paymentIntentId: string | null
  /** Order metadata stamped at create-payment-intent / create-checkout-session. */
  metadata: Record<string, any>
  /** Ticket owner: an account uid or a per-order `guest_…` id. */
  buyerId: string
  /** Set for a guest order (details come off the order, never the request). */
  guestRecipient: GuestOrderRecipient | null
  /** Buyer email Stripe collected (hosted checkout), for the promo buyer key. */
  customerEmail?: string | null
  /** What Stripe charged, in the charged currency's minor units. */
  amountTotalCents: number
  chargedCurrency: string
  /**
   * Whether the charge was a destination charge (money already sent on to the
   * organizer's connected account). null = unknown; resolved from Stripe when a
   * refund needs it.
   */
  destinationCharge: boolean | null
  logPrefix?: string
}

export type StripeFulfillmentResult =
  | { outcome: 'fulfilled'; ticketIds: string[]; alreadyFulfilled: boolean }
  /** Tickets exist, but a bookkeeping step failed and must be retried. */
  | { outcome: 'partial'; ticketIds: string[]; failedSteps: string[] }
  /** Another runner is mid-way through this order. Retry later. */
  | { outcome: 'in_progress' }
  /** soldOut: the refund was for a sell-out (not a bad or already-claimed order). */
  | { outcome: 'capacity_refunded'; refundId: string | null; soldOut?: boolean }
  /** Sold out and the automatic refund FAILED — flagged needs_refund. */
  | { outcome: 'refund_failed'; error: string }

type StepName =
  | 'inventory'
  | 'promo'
  | 'promoter'
  | 'attribution'
  | 'earnings'
  | 'guest_attach'
  | 'notify'
  | 'registration_answers'

type StepClaim = 'run' | 'done' | 'in_progress' | 'stale'

// ── Ledger helpers ───────────────────────────────────────────────────────────

/**
 * The inventory reservation an order converts: the seat hold placed at
 * create-payment-intent, or (an order from before seat holds) one keyed by the
 * payment, so every path that fulfils this payment converts the same one.
 */
export function stripeReservationId(metadata: Record<string, any>, paymentId: string): string {
  const hold = String(metadata?.seatHoldId || '')
  return /^hold_[a-f0-9]{32}$/.test(hold) ? hold : `stripe_${stripeOrderDocId(paymentId)}`
}

export function stripeOrderDocId(paymentId: string): string {
  return String(paymentId).replace(/[^A-Za-z0-9_.-]/g, '_').slice(0, 1400)
}

function orderRefFor(paymentId: string) {
  return adminDb.collection(STRIPE_ORDERS_COLLECTION).doc(stripeOrderDocId(paymentId))
}

/**
 * Ticket ids for an order: deterministic per (payment, index), so a re-run
 * writes the SAME documents instead of a second set — but not guessable from the
 * PaymentIntent id alone. The ticket id is also what the door scanner reads off
 * the QR code, so a plain `${pi}_${i}` would let anyone holding one ticket of an
 * order derive its siblings' QR codes.
 */
export function deterministicTicketId(paymentId: string, index: number): string {
  const secret =
    process.env.TICKET_ID_SECRET || process.env.STRIPE_WEBHOOK_SECRET || process.env.STRIPE_SECRET_KEY || 'tikem'
  const tag = createHmac('sha256', secret).update(`${paymentId}:${index}`).digest('hex').slice(0, 16)
  return `${stripeOrderDocId(paymentId)}_${index}_${tag}`
}

/** Read the ledger for an order. Never throws. */
export async function getStripeOrderState(paymentId: string): Promise<Record<string, any> | null> {
  try {
    const snap = await orderRefFor(paymentId).get()
    return snap.exists ? (snap.data() as Record<string, any>) : null
  } catch {
    return null
  }
}

/** Ids of every ticket already carrying this payment reference. */
export async function findTicketIdsForPayment(paymentId: string): Promise<string[]> {
  const snap = await adminDb.collection('tickets').where('payment_id', '==', paymentId).get()
  return snap.docs.map((d: any) => String(d.id))
}

/**
 * True once any ticket exists for this payment. Callers use it to decide that a
 * claim must NOT be released after a failure: the ledger lets the next attempt
 * resume, so nothing is gained by inviting a concurrent one.
 */
export async function stripeOrderHasTickets(paymentId: string): Promise<boolean> {
  const state = await getStripeOrderState(paymentId)
  if (state?.tickets_issued_at) return true
  try {
    return (await findTicketIdsForPayment(paymentId)).length > 0
  } catch {
    // Can't tell: assume tickets exist, which is the side that never re-issues.
    return true
  }
}

async function claimStep(orderRef: any, step: StepName, staleMs: number): Promise<StepClaim> {
  return adminDb.runTransaction(async (tx: any) => {
    const snap = await tx.get(orderRef)
    const data = snap.exists ? snap.data() || {} : {}
    const steps = { ...(data.steps || {}) }
    const cur = steps[step]
    if (cur?.done_at) return 'done' as StepClaim
    const now = new Date().toISOString()
    if (cur?.started_at) {
      const age = Date.now() - new Date(cur.started_at).getTime()
      if (Number.isFinite(age) && age < staleMs) return 'in_progress' as StepClaim
      steps[step] = { started_at: now, stale_from: cur.started_at }
      tx.set(orderRef, { steps, updated_at: now }, { merge: true })
      return 'stale' as StepClaim
    }
    steps[step] = { started_at: now }
    tx.set(orderRef, { steps, updated_at: now }, { merge: true })
    return 'run' as StepClaim
  })
}

/** Record a step's completion (value) or clear it (null) so a retry can run it. */
async function settleStep(orderRef: any, step: StepName, value: Record<string, any> | null, extra?: Record<string, any>) {
  await adminDb.runTransaction(async (tx: any) => {
    const snap = await tx.get(orderRef)
    const data = snap.exists ? snap.data() || {} : {}
    const steps = { ...(data.steps || {}) }
    const now = new Date().toISOString()
    if (value) steps[step] = { ...(steps[step] || {}), ...value, done_at: now }
    else delete steps[step]
    tx.set(orderRef, { steps, updated_at: now, ...(extra || {}) }, { merge: true })
  })
}

async function flagReconcile(orderRef: any, step: StepName, logPrefix: string, paymentId: string) {
  console.error(`${logPrefix} RECONCILE: step "${step}" started but never confirmed for ${paymentId}; not re-running money bookkeeping`)
  await settleStep(orderRef, step, { unconfirmed: true }, {
    needs_reconcile: true,
    [`reconcile_${step}`]: true,
  }).catch(() => undefined)
}

// ── The event is gone ───────────────────────────────────────────────────────

/** Stripe can deliver a webhook late; an event that ended within this is still honoured. */
export const ENDED_EVENT_FULFILMENT_GRACE_MS = 6 * 60 * 60 * 1000

/**
 * 'event_cancelled' / 'event_ended' / 'event_not_found' when a paid order for
 * this event must be refunded instead of issued, else null. Deliberately
 * narrower than checkEventPurchasable: an unpublished or payout-frozen event
 * still happens, so a buyer who paid keeps their ticket.
 */
export function eventGoneForFulfilment(event: Record<string, any> | null | undefined, now: Date = new Date()): string | null {
  if (!event) return 'event_not_found'
  const status = String(event.status ?? '').toLowerCase()
  if (status === 'cancelled' || status === 'canceled' || event.cancelled_at) return 'event_cancelled'
  const end = toDate(event.end_datetime ?? event.endDatetime)
  const start = toDate(event.start_datetime ?? event.startDatetime)
  const cutoff = end ?? (start ? new Date(start.getTime() + NO_END_TIME_SALES_GRACE_MS) : null)
  if (cutoff && cutoff.getTime() + ENDED_EVENT_FULFILMENT_GRACE_MS < now.getTime()) return 'event_ended'
  return null
}

function toDate(value: unknown): Date | null {
  if (!value) return null
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value
  if (typeof (value as any)?.toDate === 'function') return (value as any).toDate()
  if (typeof value === 'string' || typeof value === 'number') {
    const d = new Date(value)
    return Number.isNaN(d.getTime()) ? null : d
  }
  const seconds = (value as any)?.seconds ?? (value as any)?._seconds
  return typeof seconds === 'number' ? new Date(seconds * 1000) : null
}

// ── Refund on sell-out ──────────────────────────────────────────────────────

/**
 * Refund a paid order that will never get tickets: sold out after payment, or
 * an order whose metadata cannot be honoured (an invalid quantity). The
 * `refundReason` is recorded on the order; `reason` is the capacity detail.
 */
async function refundSoldOutOrder(
  input: StripeOrderInput,
  orderRef: any,
  reason: string,
  refundReason: string = 'capacity_exceeded'
): Promise<StripeFulfillmentResult> {
  const logPrefix = input.logPrefix || '[stripe-fulfillment]'
  const now = new Date().toISOString()
  const pi = input.paymentIntentId

  // Nothing is issued for a refunded order, so a free claim it took goes back.
  // Best-effort: a failure here must never stand in the way of the refund.
  const md = input.metadata || {}
  if (md.eventId) {
    await releaseUnusedFreeClaimForOrder(
      String(md.eventId),
      {
        isGuest: Boolean(input.guestRecipient) || md.isGuest === 'true',
        id: input.buyerId,
        email: input.guestRecipient?.email || md.guestEmail || null,
      },
      input.paymentId
    ).catch((e) => console.error(`${logPrefix} could not release the free claim`, { message: e?.message }))
  }

  // Its seat hold (if it still has one) goes back on sale. Never a sold seat.
  if (md.seatHoldId) await releaseSeatHold(md.seatHoldId, { logPrefix })

  // Record the decision FIRST: from here on every retry refunds, never issues.
  await orderRef.set(
    {
      status: 'refund_pending',
      refund_reason: refundReason,
      capacity_reason: reason,
      // Flagged until the refund is confirmed below, so a crash in between
      // still leaves the order in the refund queue.
      needs_refund: true,
      updated_at: now,
    },
    { merge: true }
  )

  if (!pi) {
    const error = 'no_payment_intent_to_refund'
    console.error(`${logPrefix} NEEDS MANUAL REFUND: sold out after payment and no PaymentIntent to refund`, {
      paymentId: input.paymentId,
    })
    await orderRef.set({ status: 'refund_failed', needs_refund: true, refund_error: error, updated_at: now }, { merge: true })
    return { outcome: 'refund_failed', error }
  }

  let destination = input.destinationCharge
  if (destination === null) destination = await isDestinationCharge(pi)
  if (destination === null) {
    destination = String(input.metadata?.payoutProvider || '').toLowerCase() === 'stripe_connect'
  }

  const res = await processStripeRefund(pi, undefined, {
    // A destination charge already sent the money to the organizer's connected
    // account: without these flags the refund would come out of Tikèm's balance
    // while the organizer kept the sale.
    reverseTransfer: destination,
    refundApplicationFee: destination,
    idempotencyKey: `tikem-capacity-refund-${pi}`,
  })

  if (!res.success) {
    const error = res.error || 'stripe_refund_failed'
    console.error(`${logPrefix} AUTO-REFUND FAILED for sold-out order — buyer was charged and holds no ticket`, {
      paymentIntentId: pi,
      error,
    })
    await orderRef.set(
      { status: 'refund_failed', needs_refund: true, refund_error: error, updated_at: new Date().toISOString() },
      { merge: true }
    )
    return { outcome: 'refund_failed', error }
  }

  await orderRef.set(
    {
      status: 'refunded_capacity',
      needs_refund: false,
      refund_error: null,
      refund_id: res.refundId || null,
      refund_reverse_transfer: destination,
      refunded_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    },
    { merge: true }
  )
  const soldOut = isSoldOutRefundReason(reason)
  await tellBuyerAboutRefund(input, md.eventId ? String(md.eventId) : '', orderRef, soldOut).catch((e) =>
    console.error(`${logPrefix} could not tell the buyer about the refund`, { message: e?.message })
  )
  return { outcome: 'capacity_refunded', refundId: res.refundId || null, soldOut }
}

/**
 * The buyer paid, the order could not be filled and the money went back: say so, by an in-app
 * notice (accounts) and an email (everyone), instead of leaving them with a charge they cannot see
 * and, on some screens, a "payment successful" message.
 */
const SOLD_OUT_REFUND_COPY = {
  en: {
    fallbackTitle: 'your event',
    title: 'Sold out: you were refunded',
    subject: (e: string) => `Refunded: ${e} sold out`,
    refundedTitle: 'Your payment was refunded',
    refundedSubject: (e: string) => `Refunded: ${e}`,
    refundedBody: (e: string) =>
      `We could not complete your order for ${e}, so your payment was refunded in full; it can take 5 to 10 days to show on your statement.`,
    body: (e: string) =>
      `Sorry, the tickets for ${e} sold out while you were paying. Your payment was refunded in full; it can take 5 to 10 days to show on your statement.`,
  },
  fr: {
    fallbackTitle: 'votre événement',
    title: 'Complet : vous avez été remboursé',
    subject: (e: string) => `Remboursé : ${e} est complet`,
    refundedTitle: 'Votre paiement a été remboursé',
    refundedSubject: (e: string) => `Remboursé : ${e}`,
    refundedBody: (e: string) =>
      `Nous n’avons pas pu finaliser votre commande pour ${e} : votre paiement a été remboursé en totalité ; comptez 5 à 10 jours pour le voir sur votre relevé.`,
    body: (e: string) =>
      `Désolé, les billets pour ${e} se sont vendus pendant votre paiement. Votre paiement a été remboursé en totalité ; comptez 5 à 10 jours pour le voir sur votre relevé.`,
  },
  ht: {
    fallbackTitle: 'evènman ou an',
    title: 'Li fini: yo ranbouse w',
    subject: (e: string) => `Ranbouse: ${e} fin vann`,
    refundedTitle: 'Yo ranbouse peman ou',
    refundedSubject: (e: string) => `Ranbouse: ${e}`,
    refundedBody: (e: string) =>
      `Nou pa t ka fini kòmand ou pou ${e}, kidonk yo ranbouse w tout kòb ou; li ka pran 5 a 10 jou pou w wè l sou relve w.`,
    body: (e: string) =>
      `Nou regrèt, tikè pou ${e} yo te fin vann pandan w t ap peye. Yo ranbouse w tout kòb ou; li ka pran 5 a 10 jou pou w wè l sou relve w.`,
  },
} satisfies Record<EmailLang, unknown>

/** Refund reasons that mean "it sold out while you paid" (inventory refusals). Pure; exported for tests. */
const SOLD_OUT_REASONS = new Set(['capacity_exceeded', 'event_capacity', 'tier_capacity', 'addon_capacity'])
export function isSoldOutRefundReason(reason: unknown): boolean {
  return SOLD_OUT_REASONS.has(String(reason || '').trim().toLowerCase())
}

/** The buyer-facing wording for an automatic refund: "sold out" only when it really sold out. */
export function soldOutRefundNotice(lang: EmailLang, eventTitle: string, soldOut: boolean) {
  const copy = SOLD_OUT_REFUND_COPY[lang] || SOLD_OUT_REFUND_COPY.en
  const title = String(eventTitle || '').replace(/[\r\n]+/g, ' ').trim() || copy.fallbackTitle
  return soldOut
    ? { title: copy.title, subject: copy.subject(title), body: copy.body(title) }
    : { title: copy.refundedTitle, subject: copy.refundedSubject(title), body: copy.refundedBody(title) }
}

async function tellBuyerAboutRefund(input: StripeOrderInput, eventId: string, orderRef: any, soldOut: boolean): Promise<void> {
  // Once per order: the webhook and the browser's confirm call can both get here.
  const first = await adminDb.runTransaction(async (tx: any) => {
    const snap = await tx.get(orderRef)
    if (snap?.exists && (snap.data() as any)?.buyer_told_at) return false
    tx.set(orderRef, { buyer_told_at: new Date().toISOString() }, { merge: true })
    return true
  })
  if (!first) return
  let event: Record<string, any> | null = null
  if (eventId) {
    const ev = await adminDb.collection('events').doc(eventId).get()
    event = ev.exists ? ((ev.data() as any) ?? null) : null
  }
  const isGuest = Boolean(input.guestRecipient) || input.metadata?.isGuest === 'true'
  const buyerId = !isGuest && input.buyerId ? String(input.buyerId) : null
  let email = String(input.guestRecipient?.email || input.metadata?.guestEmail || '').trim()
  const lang = await resolveEmailLang({ userId: buyerId, email: email || null, event })
  const notice = soldOutRefundNotice(lang, String(event?.title || ''), soldOut)
  const message = notice.body
  if (buyerId) {
    await createNotification(buyerId, 'ticket_purchased', notice.title, message, eventId ? `/events/${eventId}` : undefined, {
      kind: soldOut ? 'sold_out_refund' : 'order_refund',
      eventId,
    })
    if (!email) {
      const u = await adminDb.collection('users').doc(buyerId).get()
      email = String((u.exists && (u.data() as any)?.email) || '').trim()
    }
  }
  if (email) {
    await sendEmail({
      to: email,
      subject: notice.subject,
      html: `<p>${message.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`,
    })
  }
}

// ── Multi-tier orders ───────────────────────────────────────────────────────

/**
 * One plan entry per ticket of a multi-tier order, in line order: N tickets of
 * each tier, each at its own post-promo face value.
 *
 * The buyer fee (buyer-pays markets) is spread over the PAID tickets in
 * proportion to their face value, to the cent, with the rounding remainder on
 * the last one — so a refund returns each ticket's own face value and a free
 * ticket in the cart never carries part of the fee.
 */
export async function planMultiTierTickets(
  lines: CardOrderLine[],
  opts: { chargeRate: number; buyerFeeCentsTotal: number }
): Promise<Array<{ tierId: string; tierName: string; unitFace: number; charged: number; buyerFee: number }>> {
  // Tier names for the ticket; the breakdown carries ids only (metadata is
  // capped at 500 characters). A tier deleted since checkout reads as "Ticket".
  const names = await Promise.all(
    lines.map(async (l) => {
      try {
        const snap = await adminDb.collection('ticket_tiers').doc(l.tierId).get()
        return snap.exists ? String(snap.data()?.name || 'Ticket') : 'Ticket'
      } catch {
        return 'Ticket'
      }
    })
  )

  const rate = opts.chargeRate > 0 ? opts.chargeRate : 1
  const units = lines.flatMap((l, i) =>
    Array.from({ length: l.quantity }, () => ({
      tierId: l.tierId,
      tierName: names[i],
      unitFace: l.unitPrice,
      faceChargedCents: Math.round(l.unitPrice * rate * 100),
    }))
  )

  const feeTotal = Math.max(0, Math.round(opts.buyerFeeCentsTotal || 0))
  const paidFaceCents = units.reduce((sum, u) => sum + u.faceChargedCents, 0)
  const lastPaid = units.map((u) => u.faceChargedCents > 0).lastIndexOf(true)
  let feeAllocated = 0
  return units.map((u, i) => {
    let feeCents = 0
    if (feeTotal > 0 && paidFaceCents > 0 && u.faceChargedCents > 0) {
      feeCents = i === lastPaid ? feeTotal - feeAllocated : Math.floor((feeTotal * u.faceChargedCents) / paidFaceCents)
      feeAllocated += feeCents
    }
    return {
      tierId: u.tierId,
      tierName: u.tierName,
      unitFace: u.unitFace,
      charged: (u.faceChargedCents + feeCents) / 100,
      buyerFee: feeCents / 100,
    }
  })
}

// ── The pipeline ────────────────────────────────────────────────────────────

export async function fulfillStripeOrder(input: StripeOrderInput): Promise<StripeFulfillmentResult> {
  const logPrefix = input.logPrefix || '[stripe-fulfillment]'
  const m = input.metadata || {}
  const eventId = String(m.eventId || '')
  const orderRef = orderRefFor(input.paymentId)

  const initialSnap = await orderRef.get()
  const initial: Record<string, any> = initialSnap.exists ? initialSnap.data() || {} : {}

  // The quantity the intent was priced for, validated exactly as checkout
  // validates it (lib/tickets/purchasable: a whole number in [1, 50]). It used
  // to be parseInt-clamped to >= 1, so an intent created for '0.01' tickets
  // before the checkout fix was issued a whole ticket. Metadata with no
  // quantity at all predates the field and means one ticket. An order whose
  // tickets were already issued keeps the count it was issued with.
  const rawQuantity = m.quantity
  const parsedQuantity =
    rawQuantity === undefined || rawQuantity === null || rawQuantity === '' ? 1 : parseTicketQuantity(rawQuantity)
  const issuedQuantity = Number(initial.quantity)
  const resolvedQuantity =
    parsedQuantity ??
    (initial.tickets_issued_at && Number.isInteger(issuedQuantity) && issuedQuantity > 0 ? issuedQuantity : null)

  if (initial.status === 'fulfilled') {
    return { outcome: 'fulfilled', ticketIds: initial.ticket_ids || [], alreadyFulfilled: true }
  }
  if (initial.status === 'refunded_capacity') {
    return {
      outcome: 'capacity_refunded',
      refundId: initial.refund_id || null,
      soldOut: isSoldOutRefundReason(initial.capacity_reason || 'capacity_exceeded'),
    }
  }
  if (['refund_pending', 'refund_failed'].includes(String(initial.status))) {
    return refundSoldOutOrder(
      input,
      orderRef,
      String(initial.capacity_reason || 'capacity_exceeded'),
      String(initial.refund_reason || 'capacity_exceeded')
    )
  }

  // Tickets issued by the pre-ledger code (random ids): that order was fulfilled
  // in full by the old pipeline. Adopt it rather than issuing a second set.
  if (!initial.tickets_issued_at) {
    const legacy = await findTicketIdsForPayment(input.paymentId)
    if (legacy.length > 0) {
      await orderRef.set(
        { status: 'fulfilled', ticket_ids: legacy, legacy_fulfilment: true, updated_at: new Date().toISOString() },
        { merge: true }
      )
      return { outcome: 'fulfilled', ticketIds: legacy, alreadyFulfilled: true }
    }
  }

  // A multi-tier order carries its per-tier breakdown in `t`
  // (lib/checkout/card-order-lines). One that cannot be read is never guessed at
  // — issuing N copies of one tier is exactly the bug the breakdown exists to fix.
  const decodedLines = decodeCardOrderLines(m)
  if (decodedLines.present && !decodedLines.ok) {
    console.error(`${logPrefix} refusing to issue tickets for unreadable tier lines — refunding`, {
      paymentId: input.paymentId,
    })
    return refundSoldOutOrder(input, orderRef, 'invalid_order_lines', 'invalid_order_lines')
  }
  let orderLines: CardOrderLine[] | null = decodedLines.present && decodedLines.ok ? decodedLines.lines : null

  // Add-ons (lib/addons/addOns.ts) ride as `ao` with their face and fee share.
  // Unreadable lines are never guessed at either: the order is refunded.
  const decodedAddOns = decodeAddOnLines(m)
  if (decodedAddOns.present && !decodedAddOns.ok) {
    console.error(`${logPrefix} refusing to issue an order with unreadable add-on lines — refunding`, {
      paymentId: input.paymentId,
    })
    return refundSoldOutOrder(input, orderRef, 'invalid_add_on_lines', 'invalid_add_on_lines')
  }
  const addOnLines = decodedAddOns.present && decodedAddOns.ok ? decodedAddOns.lines : []
  const nonNegCents = (v: unknown) => {
    const n = Math.round(Number(v))
    return Number.isFinite(n) && n > 0 ? n : 0
  }
  // In the CHARGED currency's minor units, as the intent was priced.
  const addOnFaceChargedCents = addOnLines.length > 0 ? nonNegCents(m.aoFaceCents) : 0
  const addOnFeeChargedCents = addOnLines.length > 0 && m.feeIncidence === 'buyer' ? nonNegCents(m.aoFeeCents) : 0
  const addOnChargedCents = addOnFaceChargedCents + addOnFeeChargedCents

  // FREE lines (list price 0) are the buyer's one free claim for this event,
  // under the same lock the free-claim route uses (lib/tickets/free-claim-policy).
  // Checkout refused a buyer who had already claimed, but two orders paid side by
  // side would both have passed that check: the lock is taken HERE, atomically,
  // once per order. A claim that belongs to another order means this order's free
  // lines are not issued — they cost nothing, so the buyer is owed nothing for
  // them — and the paid lines are issued as normal. The decision is stored on
  // the ledger so a retry issues exactly the same set.
  const freeClaimant = {
    isGuest: Boolean(input.guestRecipient) || m.isGuest === 'true',
    id: input.buyerId,
    email: input.guestRecipient?.email || m.guestEmail || null,
  }
  // A SINGLE-line order (no per-tier breakdown: a legacy single-price event)
  // whose ticket is free can only be paid because of its add-ons. It is a free
  // claim like any other: without the lock, buying a cheap add-on again and
  // again would hand out unlimited free tickets.
  const singleLineFree =
    !orderLines &&
    addOnLines.length > 0 &&
    (m.originalPrice ?? m.priceInOriginalCurrency) != null &&
    Number(m.originalPrice ?? m.priceInOriginalCurrency) <= 0
  const hasFreeLines = singleLineFree || Boolean(orderLines?.some((l) => l.unitOriginal <= 0))
  let freeClaimDecision: string | null = hasFreeLines ? initial.free_claim_decision || null : null
  if (singleLineFree && !freeClaimDecision) {
    const held = await takeFreeClaimForOrder(eventId, freeClaimant, input.paymentId)
    freeClaimDecision = held ? 'kept' : 'dropped'
    await orderRef.set(
      {
        free_claim_decision: freeClaimDecision,
        ...(held ? {} : { free_lines_dropped_reason: 'already_claimed' }),
        updated_at: new Date().toISOString(),
      },
      { merge: true }
    )
  }
  if (singleLineFree && freeClaimDecision === 'dropped') {
    console.warn(`${logPrefix} free ticket not issued (free claim already used) — refunding the order`, {
      paymentId: input.paymentId,
    })
    return refundSoldOutOrder(input, orderRef, 'already_claimed', 'already_claimed')
  }
  if (orderLines && hasFreeLines && !freeClaimDecision) {
    const held = await takeFreeClaimForOrder(eventId, freeClaimant, input.paymentId)
    freeClaimDecision = held ? 'kept' : 'dropped'
    const dropped = held ? [] : orderLines.filter((l) => l.unitOriginal <= 0)
    if (!held) {
      console.warn(`${logPrefix} free lines not issued: the buyer's free claim for this event is already used`, {
        paymentId: input.paymentId,
      })
    }
    await orderRef.set(
      {
        free_claim_decision: freeClaimDecision,
        ...(dropped.length ? { free_lines_dropped: dropped, free_lines_dropped_reason: 'already_claimed' } : {}),
        updated_at: new Date().toISOString(),
      },
      { merge: true }
    )
  }
  if (orderLines && freeClaimDecision === 'dropped') {
    orderLines = orderLines.filter((l) => l.unitOriginal > 0)
  }
  // A free ticket + add-ons order whose free claim went to another order has
  // no ticket left to carry the add-ons: refund it rather than sell add-ons alone.
  if (orderLines && orderLines.length === 0) {
    console.warn(`${logPrefix} no ticket left to issue (free claim already used) — refunding the add-ons`, {
      paymentId: input.paymentId,
    })
    return refundSoldOutOrder(input, orderRef, 'already_claimed', 'already_claimed')
  }

  // A paid intent whose quantity is not a valid whole number: never issue.
  // Refunded through the same path as a sell-out, flagged needs_refund.
  if (!orderLines && resolvedQuantity === null) {
    console.error(`${logPrefix} refusing to issue tickets for an invalid metadata quantity — refunding`, {
      paymentId: input.paymentId,
      quantity: rawQuantity,
    })
    return refundSoldOutOrder(input, orderRef, 'invalid_quantity', 'invalid_quantity')
  }
  // The lines are the authority for a multi-tier order; `quantity` there is only
  // their sum, written for humans and older tooling.
  const quantity: number = orderLines
    ? orderLines.reduce((sum, l) => sum + l.quantity, 0)
    : (resolvedQuantity as number)

  // ── Derived order facts ──
  const eventCurrency = normalizeEventCurrency(m.originalCurrency)
  const chargedCurrency = String(input.chargedCurrency || 'usd').toUpperCase()
  // The add-ons' charge is booked on the first ticket (below); the tickets split
  // the rest exactly as before.
  const ticketsChargedCents = Math.max(0, (Number(input.amountTotalCents) || 0) - addOnChargedCents)
  const pricePerTicketCharged = ticketsChargedCents / 100 / quantity
  const priceInOriginal = Number(m.priceInOriginalCurrency || m.finalPrice || 0)
  const unitFace = Number.isFinite(priceInOriginal) && priceInOriginal > 0 ? priceInOriginal : pricePerTicketCharged
  const buyerFeeCentsTotal =
    m.feeIncidence === 'buyer' ? Math.max(0, Number(m.buyerFeeCents || 0) - addOnFeeChargedCents) : 0
  const perTicketBuyerFeeCharged =
    Number.isFinite(buyerFeeCentsTotal) && buyerFeeCentsTotal > 0
      ? Math.round(buyerFeeCentsTotal / quantity) / 100
      : 0
  const exchangeRateUsed = m.exchangeRate ? parseFloat(String(m.exchangeRate)) : null
  // Event currency → charged currency, for an HTG event charged in USD.
  const chargeRate =
    exchangeRateUsed && Number.isFinite(exchangeRateUsed) && exchangeRateUsed > 0 && eventCurrency !== chargedCurrency
      ? exchangeRateUsed
      : 1
  const orderGrossCents = orderLines
    ? orderLines.reduce((sum, l) => sum + Math.round(l.unitPrice * 100) * l.quantity, 0)
    : Math.round(unitFace * quantity * 100)
  // Add-on face in the EVENT currency: part of what the organizer sold, so the
  // earnings ledger and attribution count it; promoter commission stays on tickets.
  const addOnGrossCents = addOnFaceCents(addOnLines)
  // Tickets that cost something: the market's fixed fee (US/CA/FR) is per PAID
  // ticket, so the earnings ledger must not count a free line of a mixed cart.
  const paidQuantity = orderLines
    ? orderLines.reduce((sum, l) => sum + (l.unitPrice > 0 ? l.quantity : 0), 0)
    : quantity
  const isConnect =
    String(m.payoutProvider || '').toLowerCase() === 'stripe_connect' || input.destinationCharge === true
  const paymentMethod = isConnect ? 'stripe_connect' : 'stripe'
  // Where the money sits (lib/payouts/funds-rail): the organizer's connected
  // account for a destination charge, Tikèm's own Stripe balance otherwise
  // (every Haiti card sale). Decided from the charge, never from the event.
  const fundsRail = isConnect ? 'stripe_connect' : 'stripe_platform'
  // The guarded USD/HTG rate a converted order was charged at (lib/fx/usd-htg),
  // as create-payment-intent stamped it. Empty on a same-currency order.
  const fxBase = Number(m.fxBaseRate)
  const fxFields =
    Number.isFinite(fxBase) && fxBase > 0
      ? {
          exchange_rate_base: fxBase,
          exchange_rate_source: m.fxSource ? String(m.fxSource) : null,
          exchange_rate_provider: m.fxProvider ? String(m.fxProvider) : null,
          exchange_rate_fetched_at: m.fxFetchedAt ? String(m.fxFetchedAt) : null,
        }
      : {}
  const feeIncidence = m.feeIncidence === 'buyer' ? 'buyer' : 'organizer'
  const attribution = attributionFromStripeMetadata(m)
  const guest = input.guestRecipient
  const tierId = String(m.tierId || '')
  const tierName = String(m.tierName || 'General Admission')

  // ── 0. The event must still be on ──
  // A buyer can open checkout, the organizer cancels, and the buyer pays a
  // minute later (payment audit, 2026-11-17). Issuing then sent the money to a
  // cancelled event with a ticket for nothing. A paid order for an event that
  // was cancelled, or ended more than a webhook-delay ago, is refunded through
  // the same path as a sell-out instead. Only before any seat was converted:
  // an order already past this point was decided while the event was on.
  if (!initial.steps?.inventory?.done_at && !initial.tickets_issued_at && eventId) {
    const liveSnap = await adminDb.collection('events').doc(eventId).get()
    const gone = eventGoneForFulfilment(liveSnap.exists ? liveSnap.data() : null)
    if (gone) {
      console.error(`${logPrefix} paid order for an event that is ${gone} — refunding`, {
        paymentId: input.paymentId,
        eventId,
      })
      return refundSoldOutOrder(input, orderRef, gone, gone)
    }
  }

  // ── 1. Inventory: the authoritative oversell gate, reserved exactly once ──
  // The seats were HELD when the PaymentIntent was created (seatHoldId); the
  // hold converts into a sale here. An order without a hold (created before
  // seat holds, or whose hold expired) reserves fresh, still atomically.
  // Keyed by the hold / payment, so a re-run never counts the order twice.
  if (!initial.steps?.inventory?.done_at) {
    const claim = await claimStep(orderRef, 'inventory', INVENTORY_STALE_MS)
    if (claim === 'in_progress') return { outcome: 'in_progress' }
    if (claim === 'stale') {
      // A previous runner died mid-step. The conversion is idempotent per
      // reservation id, so it is simply run again (never an unchecked issue).
      console.warn(`${logPrefix} inventory step went stale; re-running the idempotent conversion`, {
        paymentId: input.paymentId,
      })
    }
    if (claim === 'run' || claim === 'stale') {
      const reservation = await convertSeatHold({
        eventId,
        quantity,
        tierIncrements: buildTierSoldIncrements(
          orderLines
            ? orderLines.map((l) => ({ tierId: l.tierId, quantity: l.quantity }))
            : tierId
              ? [{ tierId, quantity }]
              : []
        ),
        addOnIncrements: addOnIncrements(addOnLines),
        reservationId: stripeReservationId(m, input.paymentId),
        logPrefix,
      })
      if (!reservation.ok && reservation.reason === 'busy') {
        // Contention, not a sell-out: nothing was reserved. Clear the step and
        // throw, so the webhook answers 500 and Stripe retries the delivery.
        await settleStep(orderRef, 'inventory', null)
        throw new Error('inventory_busy: could not confirm seats for a paid order; retry')
      }
      if (!reservation.ok) {
        console.error(`${logPrefix} capacity exceeded after payment — auto-refunding`, {
          paymentId: input.paymentId,
          reason: reservation.reason,
        })
        await settleStep(orderRef, 'inventory', null)
        return refundSoldOutOrder(input, orderRef, String(reservation.reason || 'capacity_exceeded'))
      }
      await settleStep(orderRef, 'inventory', { reserved: quantity, reservation_id: reservation.reservationId || null })
    }
  }

  // ── 2. Tickets: all-or-nothing, deterministic ids ──
  const eventSnap = eventId ? await adminDb.collection('events').doc(eventId).get() : null
  const eventDetails: Record<string, any> | null = eventSnap?.exists ? { id: eventSnap.id, ...(eventSnap.data() as any) } : null

  const attendee: Record<string, any> | null = guest
    ? { email: guest.email, full_name: guest.name, phone: guest.phone }
    : await (async () => {
        if (!input.buyerId) return null
        const snap = await adminDb.collection('users').doc(String(input.buyerId)).get()
        return snap.exists ? { id: snap.id, ...(snap.data() as any) } : null
      })()

  // What each ticket is: its tier, face value, and share of what the card paid.
  // A single-tier order is N identical tickets, exactly as before.
  type TicketPlan = { tierId: string; tierName: string; unitFace: number; charged: number; buyerFee: number }
  let ticketPlan: TicketPlan[]
  if (orderLines) {
    ticketPlan = await planMultiTierTickets(orderLines, {
      chargeRate,
      buyerFeeCentsTotal: Number.isFinite(buyerFeeCentsTotal) ? buyerFeeCentsTotal : 0,
    })
  } else {
    ticketPlan = Array.from({ length: quantity }, () => ({
      tierId,
      tierName,
      unitFace,
      charged: pricePerTicketCharged,
      buyerFee: perTicketBuyerFeeCharged,
    }))
  }

  const ticketIds = Array.from({ length: quantity }, (_, i) => deterministicTicketId(input.paymentId, i))
  const ticketsRef = adminDb.collection('tickets')
  const nowIso = new Date().toISOString()

  // The order's add-ons, booked on its FIRST ticket: names from the event's
  // add-ons (the metadata carries ids only), each line's charge = its face plus
  // its share of the add-on fee, adding up to exactly what the card paid for them.
  const addOnNames: Record<string, string> = {}
  for (const a of Array.isArray(eventDetails?.add_ons) ? eventDetails!.add_ons : []) {
    if (a?.id) addOnNames[String(a.id)] = String(a.name || 'Add-on')
  }
  const purchasedAddOns: PurchasedAddOn[] =
    addOnLines.length > 0
      ? purchasedAddOnsFor(addOnLines, { chargeRate, addOnFeeCents: addOnFeeChargedCents, names: addOnNames })
      : []
  const round2 = (n: number) => Math.round(n * 100) / 100
  const addOnTicketFields = (index: number, plan: TicketPlan) =>
    purchasedAddOns.length === 0
      ? {}
      : index === 0
        ? {
            add_ons: purchasedAddOns,
            add_ons_charged_amount: addOnChargedCents / 100,
            add_ons_face_total: addOnGrossCents / 100,
            // The first ticket's charge includes its add-ons, so the per-ticket
            // refund flow returns them with it (face only unless the fee goes back).
            charged_amount: round2(plan.charged + addOnChargedCents / 100),
            buyer_fee_charged_amount: round2(plan.buyerFee + addOnFeeChargedCents / 100),
          }
        : { add_ons_ticket_id: ticketIds[0] }

  // The PaymentIntent's stamp is final ('none' = sold with no policy). Only a
  // PaymentIntent with no stamp at all reads the event now.
  const refundPolicySnapshot = decodeRefundPolicyStamp(m.refundPolicy) ?? refundPolicyStamp(eventDetails?.refund_policy)
  const buildTicket = (id: string, plan: TicketPlan) => ({
    id,
    event_id: eventId,
    attendee_id: input.buyerId,
    user_id: input.buyerId,
    attendee_name: attendee?.full_name || attendee?.email || 'Guest',
    ...(guest ? { is_guest: true, guest_email: guest.email, guest_phone: guest.phone || null } : {}),
    // Organizer-facing, event-currency face value.
    price_paid: plan.unitFace,
    currency: eventCurrency,
    original_currency: eventCurrency,
    exchange_rate_used: exchangeRateUsed,
    ...fxFields,
    charged_amount: plan.charged,
    charged_currency: chargedCurrency,
    // The buyer service fee inside charged_amount (charged currency, major
    // units), so a refund can return the face value without it
    // (lib/tickets/refundPlan.ts: the service fee is non-refundable).
    buyer_fee_charged_amount: plan.buyerFee,
    // Who paid the fee, from the payment that took the money (never the event's
    // editable setting). The earnings ledger and payout availability read it.
    fee_incidence: feeIncidence,
    // A destination charge is 'stripe_connect' so a refund knows to pull the
    // money back from the organizer's connected account.
    payment_method: paymentMethod,
    funds_rail: fundsRail,
    // The refund terms this ticket was SOLD under (lib/tickets/refundPolicy.ts):
    // the policy on the PaymentIntent (what checkout showed), else the event's
    // current one. Self-cancellation reads this, never the event's live policy.
    refund_policy: refundPolicySnapshot,
    payment_id: input.paymentId,
    // The inventory reservation this seat is counted under, so a refund can
    // give the seat back (lib/tickets/seatReturn).
    reservation_id: stripeReservationId(m, input.paymentId),
    promoter_id: m.promoterId || null,
    promoter_code: m.promoterCode || null,
    ...ticketAttributionFields(attribution),
    status: 'valid',
    // The scanner looks a ticket up by its document id; the QR carries it.
    qr_code_data: id,
    ticket_type: plan.tierName,
    tier_id: plan.tierId,
    tier_name: plan.tierName,
    start_datetime: eventDetails?.start_datetime || null,
    end_datetime: eventDetails?.end_datetime || null,
    event_date: eventDetails?.start_datetime || null,
    venue_name: eventDetails?.venue_name || null,
    city: eventDetails?.city || null,
    purchased_at: nowIso,
    created_at: nowIso,
    updated_at: nowIso,
  })

  // The name on each ticket (lib/tickets/holder-names), staged by
  // create-payment-intent. Resolved per index before the write so a retried
  // delivery names the same tickets the same way. Unreadable or absent = the
  // tickets carry the buyer's name, as before.
  const holderNameByIndex: string[] = await (async () => {
    const pendingId = String(m[PENDING_HOLDER_NAMES_METADATA_KEY] || '')
    if (!pendingId) return []
    try {
      const snap = await adminDb.collection(PENDING_HOLDER_NAMES_COLLECTION).doc(pendingId).get()
      const data = snap.exists ? (snap.data() as any) : null
      if (!data || String(data.event_id || '') !== String(eventId)) return []
      const take = holderNameQueue(readHolderNames(data.names, quantity))
      return ticketPlan.map((plan) => take(plan.tierId))
    } catch (err: any) {
      console.warn('[fulfillment] holder names unreadable', { paymentId: input.paymentId, message: err?.message })
      return []
    }
  })()
  const holderNameFields = (i: number) => (holderNameByIndex[i] ? { holder_name: holderNameByIndex[i] } : {})

  await adminDb.runTransaction(async (tx: any) => {
    const orderSnap = await tx.get(orderRef)
    if (orderSnap.exists && orderSnap.data()?.tickets_issued_at) return
    const refs = ticketIds.map((id) => ticketsRef.doc(id))
    const snaps = await Promise.all(refs.map((r) => tx.get(r)))
    refs.forEach((ref, i) => {
      if (!snaps[i].exists)
        tx.set(ref, { ...buildTicket(ticketIds[i], ticketPlan[i]), ...addOnTicketFields(i, ticketPlan[i]), ...holderNameFields(i) })
    })
    tx.set(
      orderRef,
      {
        status: 'issued',
        payment_id: input.paymentId,
        payment_intent_id: input.paymentIntentId,
        source: input.source,
        event_id: eventId,
        buyer_id: input.buyerId,
        quantity,
        // The refund terms of the whole order (also on each ticket).
        refund_policy: refundPolicySnapshot,
        ...(orderLines ? { tier_lines: orderLines } : {}),
        ...(purchasedAddOns.length > 0
          ? {
              add_on_lines: purchasedAddOns.map(({ picked_up_at, picked_up_by, ...line }) => line),
              add_ons_ticket_id: ticketIds[0],
              add_ons_face_cents: addOnGrossCents,
            }
          : {}),
        payment_method: paymentMethod,
        funds_rail: fundsRail,
        // The money, both sides of a converted order: what the card was charged
        // (charged currency, minor units) and the event-currency face it bought.
        charged_amount_minor: Number(input.amountTotalCents) || 0,
        charged_currency: chargedCurrency,
        face_amount_minor: orderGrossCents,
        currency: eventCurrency,
        exchange_rate_used: exchangeRateUsed,
        ...fxFields,
        ticket_ids: ticketIds,
        tickets_issued_at: nowIso,
        // A retry after a failed sell-out refund can land here once capacity
        // frees up; the buyer then holds tickets and owes no refund.
        needs_refund: false,
        updated_at: nowIso,
      },
      { merge: true }
    )
  })

  // The free claim records which tickets it issued, so the free-claim route can
  // later tell whether they were all voided (and only then reopen the claim).
  // Idempotent; a failure leaves a lock with no ids, which reads as "held" — the
  // safe side.
  if (freeClaimDecision === 'kept' && singleLineFree && ticketIds.length > 0) {
    await recordFreeClaimTickets(eventId, freeClaimant, ticketIds).catch((err: any) =>
      console.error(`${logPrefix} could not record free-claim tickets`, err?.message || err)
    )
  }
  if (freeClaimDecision === 'kept' && orderLines) {
    // Free by LIST price (a promo-zeroed paid ticket is not a free claim). The
    // plan is the lines in order, one entry per ticket.
    const isFreeTicket = orderLines.flatMap((l) => Array.from({ length: l.quantity }, () => l.unitOriginal <= 0))
    const freeIds = ticketIds.filter((_, i) => isFreeTicket[i])
    if (freeIds.length > 0) {
      await recordFreeClaimTickets(eventId, freeClaimant, freeIds).catch((err: any) =>
        console.error(`${logPrefix} could not record free-claim tickets`, err?.message || err)
      )
    }
  }

  // ── 3. Bookkeeping — each step at most once ──
  const failedSteps: string[] = []
  /** Steps left for an admin: started by a runner that never confirmed them. */
  const reconcileSteps = new Set<StepName>()
  let pendingElsewhere = false

  const runStep = async (
    step: StepName,
    opts: { idempotent: boolean },
    fn: () => Promise<Record<string, any> | void>
  ): Promise<Record<string, any> | null> => {
    const claim = await claimStep(orderRef, step, STEP_STALE_MS)
    if (claim === 'done') {
      const snap = await orderRef.get()
      return (snap.data()?.steps?.[step] as Record<string, any>) || {}
    }
    if (claim === 'in_progress') {
      pendingElsewhere = true
      return null
    }
    if (claim === 'stale' && !opts.idempotent) {
      await flagReconcile(orderRef, step, logPrefix, input.paymentId)
      reconcileSteps.add(step)
      return null
    }
    try {
      const result = (await fn()) || {}
      await settleStep(orderRef, step, result)
      return result
    } catch (err: any) {
      console.error(`${logPrefix} fulfilment step "${step}" failed for ${input.paymentId}`, err?.message || err)
      failedSteps.push(step)
      await settleStep(orderRef, step, null, { [`last_error_${step}`]: String(err?.message || err) }).catch(() => undefined)
      return null
    }
  }

  // Registration answers (lib/registration-questions): staged by
  // create-payment-intent before the card sheet opened, written on the tickets
  // here. Idempotent (one doc per ticket id), so a retry just rewrites them.
  if (m[PENDING_ANSWERS_METADATA_KEY]) {
    await runStep('registration_answers', { idempotent: true }, async () => {
      const { written } = await attachPendingAnswers({
        pendingId: String(m[PENDING_ANSWERS_METADATA_KEY]),
        eventId,
        organizerId: String(eventDetails?.organizer_id || m.organizerId || ''),
        userId: input.buyerId,
        ticketIds,
      })
      return { written }
    })
  }

  // Promo: the single redemption point for Stripe orders. The buyer key makes a
  // per-buyer cap count this order (a guest is keyed by email, not their
  // per-order id). Cap reached at confirm keeps the tickets — the buyer already
  // paid the discounted price — and is recorded for review.
  if (m.promoCodeId) {
    await runStep('promo', { idempotent: false }, async () => {
      const originalPrice = parseFloat(String(m.originalPrice || '0'))
      const finalPrice = parseFloat(String(m.finalPrice || '0'))
      const perTicketDiscount =
        Number.isFinite(originalPrice) && Number.isFinite(finalPrice) ? Math.max(0, originalPrice - finalPrice) : 0
      // A multi-tier order's discount differs per line (a percentage code takes
      // more off VIP than GA), so it is summed from the lines.
      const discountApplied = orderLines
        ? Math.round(
            orderLines.reduce((sum, l) => sum + Math.max(0, l.unitOriginal - l.unitPrice) * l.quantity, 0) * 100
          ) / 100
        : perTicketDiscount * quantity
      const redeem = await redeemPromoInTransaction({
        promoId: String(m.promoCodeId),
        qty: quantity,
        userId: input.buyerId,
        buyerKey: promoBuyerKey({
          isGuest: Boolean(guest) || m.isGuest === 'true',
          id: input.buyerId,
          email: guest?.email || m.guestEmail || input.customerEmail || null,
          phone: guest?.phone || m.guestPhone || null,
        }),
        eventId,
        discountApplied,
      })
      if (redeem.capReached) {
        console.warn(`${logPrefix} promo cap reached at confirm; tickets kept, discount not counted`, {
          promoId: m.promoCodeId,
          eventId,
          buyerCap: Boolean(redeem.buyerCapReached),
        })
      }
      return { redeemed: redeem.redeemed, cap_reached: redeem.capReached, buyer_cap_reached: Boolean(redeem.buyerCapReached) }
    })
  }

  // Promoter. On a DESTINATION charge the organizer's connected account already
  // received the full net, so Tikèm holds nothing to pay the promoter from: the
  // row is recorded UNFUNDED (informational — organizer settles with the
  // promoter directly) and nothing is withheld from the organizer's earnings.
  let promoterCommissionCents = 0
  let promoterUnresolved: 'reconcile' | 'failed' | null = null
  if (m.promoterId) {
    const res = await runStep('promoter', { idempotent: false }, async () => {
      const sale = await recordPromoterSale({
        promoterId: String(m.promoterId),
        eventId,
        ticketIds,
        quantity,
        orderGrossCents,
        currency: eventCurrency,
        paymentMethod,
        paymentId: input.paymentId,
        buyerUserId: guest || m.isGuest === 'true' ? null : input.buyerId,
        buyerEmail: guest?.email || m.guestEmail || attendee?.email || null,
        // Written unfunded atomically for a destination charge (no post-hoc flip,
        // so no window where the promoter could withdraw it from Tikèm's pool).
        funded: !isConnect,
        unfundedReason: isConnect ? 'destination_charge' : null,
      })
      return {
        recorded: sale.recorded,
        funded: sale.recorded && !isConnect,
        commission_cents: sale.recorded ? sale.commissionCents : 0,
      }
    })
    if (res?.funded) promoterCommissionCents = Math.max(0, Number(res.commission_cents) || 0)
    // Whether a commission was recorded is UNKNOWN when the step is in reconcile
    // (a runner died mid-way, now or on an earlier run) or just failed. Booking
    // earnings then would withhold 0 commission from the organizer, for good.
    if (reconcileSteps.has('promoter') || res?.unconfirmed === true) promoterUnresolved = 'reconcile'
    else if (failedSteps.includes('promoter')) promoterUnresolved = 'failed'
  }

  await runStep('attribution', { idempotent: true }, async () => {
    await recordAttributedSale(attribution, {
      eventId,
      orderKey: input.paymentId,
      quantity,
      revenueCents: orderGrossCents + addOnGrossCents,
      currency: eventCurrency,
      paymentMethod,
    })
  })

  // Friend-invite credit (lib/invites): stamps invite_inviter_uid on the
  // tickets and this order. Outside runStep on purpose: it is idempotent,
  // never throws, and must never turn a paid order into a 'partial' one.
  if (!guest && m.isGuest !== 'true') {
    await recordInvitePurchase({
      buyerUid: input.buyerId,
      eventId,
      ticketIds,
      orderKey: input.paymentId,
      orderRefs: [orderRef],
    })
  }

  // Earnings. Skipped while the promoter step is undecided elsewhere, because
  // the withheld commission depends on it. Deferred to an admin when the
  // promoter step is in reconcile (its commission is unknowable here), and left
  // for the retry when it failed (the outcome is already 'partial').
  if (promoterUnresolved === 'reconcile') {
    console.error(`${logPrefix} RECONCILE: earnings deferred for ${input.paymentId}; promoter step is unconfirmed`)
    await orderRef
      .set(
        {
          needs_reconcile: true,
          reconcile_earnings: true,
          earnings_deferred_reason: 'promoter_step_unconfirmed',
          updated_at: new Date().toISOString(),
        },
        { merge: true }
      )
      .catch(() => undefined)
  } else if (promoterUnresolved === 'failed') {
    // Nothing to do: the promoter step is retried first on the next run.
  } else if (!(m.promoterId && pendingElsewhere)) {
    await runStep('earnings', { idempotent: false }, async () => {
      // PAID tickets: the ledger charges the market's fixed fee per ticket it is
      // told about, and a free line of a mixed cart carries none.
      // Add-ons are part of what the organizer sold (event currency).
      await addTicketToEarnings(eventId, orderGrossCents + addOnGrossCents, paidQuantity, {
        currency: eventCurrency,
        paymentMethod,
        chargedAmountCents: Number(input.amountTotalCents) || 0,
        fxRate: exchangeRateUsed,
        chargedCurrency,
        feeIncidence,
        promoterCommissionCents,
      })
      return {
        gross_cents: orderGrossCents + addOnGrossCents,
        ...(addOnGrossCents > 0 ? { add_ons_gross_cents: addOnGrossCents } : {}),
        promoter_commission_cents: promoterCommissionCents,
      }
    })
  } else {
    pendingElsewhere = true
  }

  if (guest && m.guestOrderKey) {
    await runStep('guest_attach', { idempotent: true }, async () => {
      await attachTicketsToGuestOrder(String(m.guestOrderKey), ticketIds)
    })
  }

  // Delivery and notifications: best-effort, at most once. A failure here is
  // logged, never retried (a duplicate email is worse than a missing push).
  await runStep('notify', { idempotent: false }, async () => {
    const out: Record<string, any> = {}
    if (attendee) {
      // The receipt (P1-28): built from the tickets just issued, with the card
      // details fetched once from Stripe and cached on the order. Best-effort:
      // without it the email still carries the ticket.
      let receipt: Awaited<ReturnType<typeof loadReceipt>> = null
      try {
        receipt = await loadReceipt(input.paymentId)
      } catch (err: any) {
        console.warn(`${logPrefix} receipt not built`, err?.message || err)
      }
      try {
        await sendTicketConfirmation({
          receipt: receipt?.model || null,
          ticketId: ticketIds[0],
          qrPayload: ticketIds[0],
          event: eventDetails as any,
          recipient: {
            email: attendee.email,
            name: attendee.full_name,
            phone: attendee.phone,
            isGuest: Boolean(guest),
          },
          quantity,
          guestToken: guest?.guestToken || null,
          ...(purchasedAddOns.length > 0 ? { addOns: purchasedAddOns.map(addOnLabel) } : {}),
          logPrefix,
        })
        out.confirmation = true
      } catch (err: any) {
        console.error(`${logPrefix} failed to deliver ticket confirmation`, err?.message || err)
        out.confirmation_error = String(err?.message || err)
      }
    }
    // A private event's buyer may read its page (lib/events/private-access).
    if (!guest) await grantTicketHolderRead(eventDetails, eventId, input.buyerId ? String(input.buyerId) : null)
    try {
      if (!guest && !String(input.buyerId || '').startsWith('guest_')) {
        await notifyTicketPurchase(input.buyerId, eventId, eventDetails?.title || 'Event', quantity)
      }
      if (eventDetails) {
        await notifyOrganizerTicketSale(
          eventDetails.organizer_id,
          eventId,
          eventDetails.title,
          quantity,
          // The organizer is paid in the EVENT currency: a Haiti card sale
          // (charged in USD) is announced at its HTG face value.
          chargeRate !== 1 ? (orderGrossCents + addOnGrossCents) / 100 : (Number(input.amountTotalCents) || 0) / 100,
          attendee?.full_name,
          chargeRate !== 1 ? eventCurrency : chargedCurrency,
          input.buyerId ? String(input.buyerId) : null
        )
        await onSaleCompleted({ eventId, buyerId: attendee?.id ? String(attendee.id) : null })
      }
      out.notified = true
    } catch (err: any) {
      console.error(`${logPrefix} failed to send sale notifications`, err?.message || err)
      out.notify_error = String(err?.message || err)
    }
    return out
  })

  if (failedSteps.length > 0) {
    return { outcome: 'partial', ticketIds, failedSteps }
  }
  if (pendingElsewhere) {
    return { outcome: 'in_progress' }
  }

  await orderRef.set({ status: 'fulfilled', fulfilled_at: new Date().toISOString() }, { merge: true })
  return { outcome: 'fulfilled', ticketIds, alreadyFulfilled: false }
}

// ── Refunds made outside Tikèm (Stripe dashboard, Radar, support) ────────────

const ACCOUNTED_REFUND_STATUSES = new Set(['approved', 'processing', 'manual_required'])
const VOID_TICKET_STATUSES = new Set(['refunded', 'cancelled', 'canceled', 'refund_pending'])

export interface ChargeRefundResult {
  paymentIntentId: string | null
  ticketsMatched: number
  markedRefunded: string[]
  /** Refunded cents that did not add up to a whole ticket — left for an admin. */
  unallocatedCents: number
}

/**
 * Apply a `charge.refunded` event to the order's tickets.
 *
 * Tikèm's own refunds (lib/tickets/refundExecution) mark their ticket before or
 * while Stripe refunds it — those tickets are "accounted" here and left alone. A
 * refund made anywhere else (dashboard, support, Radar) used to leave the ticket
 * live and scannable and its money counted as payable to the organizer.
 *
 *  - full refund: every still-live ticket of the payment is marked refunded
 *  - partial:     the refunded amount not already accounted for is divided by
 *                 the per-ticket charge; that many tickets (unscanned first) are
 *                 marked refunded and any remainder is recorded for an admin
 *
 * Idempotent: it is recomputed from the tickets' current state, and a ticket is
 * re-checked inside its own transaction before it is marked.
 */
export async function applyStripeChargeRefund(charge: any, opts?: { logPrefix?: string }): Promise<ChargeRefundResult> {
  const logPrefix = opts?.logPrefix || '[stripe]'
  const pi: string | null =
    typeof charge?.payment_intent === 'string' ? charge.payment_intent : charge?.payment_intent?.id || null
  const result: ChargeRefundResult = { paymentIntentId: pi, ticketsMatched: 0, markedRefunded: [], unallocatedCents: 0 }
  if (!pi) return result

  const byId = new Map<string, any>()
  for (const field of ['payment_id', 'payment_intent_id']) {
    const snap = await adminDb.collection('tickets').where(field, '==', pi).get()
    snap.docs.forEach((d: any) => byId.set(String(d.id), { id: String(d.id), ref: d.ref, data: d.data() || {} }))
  }
  const tickets = Array.from(byId.values()).sort((a, b) => a.id.localeCompare(b.id))
  result.ticketsMatched = tickets.length
  if (tickets.length === 0) return result

  const isAccounted = (t: any) =>
    String(t.data.status || '').toLowerCase() === 'refunded' ||
    ACCOUNTED_REFUND_STATUSES.has(String(t.data.refund_status || '').toLowerCase())
  const accounted = tickets.filter(isAccounted)
  const candidates = tickets
    .filter((t) => !isAccounted(t) && !VOID_TICKET_STATUSES.has(String(t.data.status || '').toLowerCase()))
    // A refund should void the seat nobody has used yet before one already scanned.
    .sort((a, b) => Number(Boolean(a.data.checked_in || a.data.checked_in_at)) - Number(Boolean(b.data.checked_in || b.data.checked_in_at)))

  const amount = Math.max(0, Number(charge?.amount) || 0)
  const refunded = Math.max(0, Number(charge?.amount_refunded) || 0)
  const fullyRefunded = charge?.refunded === true || (amount > 0 && refunded >= amount)

  let toMark: any[] = []
  if (fullyRefunded) {
    toMark = candidates
  } else if (amount > 0 && refunded > 0) {
    const perTicketCents = Math.round(amount / tickets.length)
    const remaining = Math.max(0, refunded - accounted.length * perTicketCents)
    const n = perTicketCents > 0 ? Math.min(candidates.length, Math.floor((remaining + 1) / perTicketCents)) : 0
    toMark = candidates.slice(0, n)
    result.unallocatedCents = Math.max(0, remaining - n * perTicketCents)
  }

  const refunds: any[] = Array.isArray(charge?.refunds?.data) ? charge.refunds.data : []
  const latestRefundId = refunds.length > 0 ? String(refunds[0]?.id || '') || null : null
  const nowIso = new Date().toISOString()

  for (const t of toMark) {
    const marked = await adminDb.runTransaction(async (tx: any) => {
      const snap = await tx.get(t.ref)
      const cur = snap.exists ? snap.data() || {} : {}
      if (isAccounted({ data: cur }) || VOID_TICKET_STATUSES.has(String(cur.status || '').toLowerCase())) return false
      tx.set(
        t.ref,
        {
          status: 'refunded',
          refund_status: 'approved',
          // Same units refundExecution records: what the buyer was charged.
          refund_amount: Number(cur.charged_amount) || Number(cur.price_paid) || 0,
          refund_currency: String(cur.charged_currency || cur.currency || charge?.currency || 'USD').toUpperCase(),
          // Face value in the EVENT currency (no buyer fee): what payouts subtract.
          refund_face_amount: refundFaceAmount(cur),
          refund_id: latestRefundId,
          refund_source: 'stripe_charge_refunded',
          refund_error: null,
          refund_processed_at: nowIso,
          updated_at: nowIso,
        },
        { merge: true }
      )
      return true
    })
    if (marked) {
      result.markedRefunded.push(t.id)
      await returnSeatForRefundedTicket(t.id, { logPrefix: '[stripe-charge-refunded]' })
    }
  }

  // The promoter's commission goes with each refunded ticket. Reversal is per
  // ticket share (lib/promoters reversePromoterSaleForTicket), so every ticket
  // marked here is reversed — a partial refund takes back only its tickets'
  // share, and a full refund takes back the whole order.
  for (const id of result.markedRefunded) {
    await reversePromoterCommission(id, 'stripe_charge_refunded')
  }

  if (result.unallocatedCents > 0) {
    console.error(`${logPrefix} RECONCILE: partial Stripe refund does not map to whole tickets`, {
      paymentIntentId: pi,
      unallocatedCents: result.unallocatedCents,
    })
  }

  await orderRefFor(pi)
    .set(
      {
        stripe_amount_refunded: refunded,
        stripe_fully_refunded: fullyRefunded,
        refund_unallocated_cents: result.unallocatedCents,
        ...(result.unallocatedCents > 0 ? { needs_reconcile: true } : {}),
        updated_at: nowIso,
      },
      { merge: true }
    )
    .catch(() => undefined)

  return result
}
