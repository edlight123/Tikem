/**
 * What a ticket holder gets back when THEY cancel (lib/tickets/selfCancel.ts).
 * Pure, so the quote the holder confirms and the claim that moves the money
 * compute the same figure from the same ticket.
 *
 * THE OWNER'S FEE TABLE (2026-11-27):
 *   - holder cancels while the policy refunds 100%: the ticket price minus the
 *     processing fee. The holder absorbs the card processing fee, and Tikra's
 *     service fee is not refunded either.
 *   - holder cancels inside a partial window: that percentage of the ticket
 *     price, minus the processing fee.
 *   - holder cancels after the last deadline: nothing back (the seat is still
 *     freed). Nobody takes an additional loss.
 *   - organizer cancels the event / grants a full refund, Tikra refunds: not
 *     here (lib/events/cancel.ts, /api/refund-ticket, the admin review).
 *
 * The amounts:
 *   base        = the ticket's charge less the buyer service fee (refundPlan's
 *                 'retained' amount, charged currency; the first ticket of an
 *                 order carries its add-ons too)
 *   processing  = the card fee on this ticket's share of the charge:
 *                 2.9% of its charge + its share of the 30¢ per-charge fee.
 *                 0 for rails that are not a card (no card fee was paid).
 *   amount      = max(0, base × percent − processing), to the cent
 *   face_amount = face × percent: what the ORGANIZER gives back, event
 *                 currency (the payout engines subtract this, never the
 *                 charged amount; lib/payouts/availability.ts)
 */
import { FEE_CONFIG } from '@/types/earnings'

export type SelfCancelTerms = {
  /** The policy's share of the ticket price, 0..100. */
  percent: number
  /** What goes back to the holder, charged currency (major units). */
  amount: number
  currency: string
  /** The processing fee kept (charged currency, major units). */
  processing_fee: number
  /** The ticket's face value the organizer gives back (event currency, major units). */
  face_amount: number
  /** The order's add-ons the organizer gives back (first ticket only; event currency). */
  add_ons_face_amount: number
}

const round2 = (n: number) => Math.round(n * 100) / 100
const positive = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? n : 0
}

const CARD_METHODS = new Set(['stripe', 'stripe_connect', 'card'])

/** The card processing fee on one ticket's share of an order's charge. */
export function processingFeeShare(ticket: Record<string, any>, orderSize: number): number {
  const method = String(ticket?.payment_method ?? '').toLowerCase().trim()
  if (!CARD_METHODS.has(method)) return 0
  const charged = positive(ticket?.charged_amount)
  if (charged <= 0) return 0
  const n = Math.max(1, Math.floor(Number(orderSize) || 1))
  // FEE_CONFIG is in minor units for the fixed fee (30 = 30¢).
  return round2(charged * FEE_CONFIG.STRIPE_FEE_PERCENTAGE + FEE_CONFIG.STRIPE_FEE_FIXED / 100 / n)
}

export function selfCancelTerms(input: {
  ticket: Record<string, any>
  /** refundPlan's 'retained' amount for this ticket (charge less service fee). */
  base: number
  currency: string
  percent: number
  orderSize: number
}): SelfCancelTerms {
  const percent = Math.max(0, Math.min(100, Math.round(Number(input.percent) || 0)))
  const share = percent / 100
  const face = positive(input.ticket?.price_paid ?? input.ticket?.price)
  const addOnsFace = positive(input.ticket?.add_ons_face_total)
  if (percent === 0) {
    return { percent: 0, amount: 0, currency: input.currency, processing_fee: 0, face_amount: 0, add_ons_face_amount: 0 }
  }
  const processing = processingFeeShare(input.ticket, input.orderSize)
  const gross = round2(positive(input.base) * share)
  const amount = Math.max(0, round2(gross - processing))
  return {
    percent,
    amount,
    currency: input.currency,
    // What was actually kept for processing (never more than the share itself).
    processing_fee: round2(Math.min(processing, gross)),
    face_amount: round2(face * share),
    add_ons_face_amount: round2(addOnsFace * share),
  }
}

/** Read stored terms back (a review approved later executes exactly these). */
export function storedSelfCancelTerms(raw: unknown): SelfCancelTerms | null {
  if (!raw || typeof raw !== 'object') return null
  const r = raw as Record<string, unknown>
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null)
  const percent = num(r.percent)
  const amount = num(r.amount)
  const face = num(r.face_amount)
  if (percent === null || amount === null || face === null || typeof r.currency !== 'string') return null
  return {
    percent,
    amount,
    currency: r.currency,
    processing_fee: num(r.processing_fee) ?? 0,
    face_amount: face,
    add_ons_face_amount: num(r.add_ons_face_amount) ?? 0,
  }
}
