/**
 * What a ticket holder gets back when THEY cancel (lib/tickets/selfCancel.ts).
 * Pure, so the quote the holder confirms and the claim that moves the money
 * compute the same figure from the same ticket.
 *
 * OWNER DECISION (2026-11-27, revised): "We refund the tickets minus the Tikèm
 * fees, not just Stripe."
 *   - holder cancels while the policy refunds 100%: the ticket price. Tikèm's
 *     service fee is not refunded, and the card processing fee is NOT deducted
 *     on top: Tikèm's fee covers it and Tikèm absorbs the Stripe cost.
 *   - holder cancels inside a partial window: that percentage of the ticket
 *     price.
 *   - holder cancels after the last deadline: nothing back (the seat is still
 *     freed). Nobody takes an additional loss.
 *   - organizer cancels the event / grants a full refund, Tikèm refunds: not
 *     here (lib/events/cancel.ts, /api/refund-ticket, the admin review).
 *
 * The amounts:
 *   base        = the ticket's charge less Tikèm's buyer service fee
 *                 (refundPlan's 'retained' amount, charged currency; the first
 *                 ticket of an order carries its add-ons too)
 *   amount      = base × percent, to the cent: what the holder gets back
 *   face_amount = face × percent: what the ORGANIZER gives back, event
 *                 currency (the payout engines subtract this, never the
 *                 charged amount; lib/payouts/availability.ts), and exactly
 *                 what is reversed from their connected account on a
 *                 destination charge (lib/tickets/transferReversal.ts)
 *
 * $100 ticket + $10 service fee: 100% → $100 back, the organizer gives back
 * $100; 50% → $50 and $50. Tikèm keeps its $10 either way.
 */

export type SelfCancelTerms = {
  /** The policy's share of the ticket price, 0..100. */
  percent: number
  /** What goes back to the holder, charged currency (major units). */
  amount: number
  currency: string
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

export function selfCancelTerms(input: {
  ticket: Record<string, any>
  /** refundPlan's 'retained' amount for this ticket (charge less service fee). */
  base: number
  currency: string
  percent: number
}): SelfCancelTerms {
  const percent = Math.max(0, Math.min(100, Math.round(Number(input.percent) || 0)))
  const share = percent / 100
  const face = positive(input.ticket?.price_paid ?? input.ticket?.price)
  const addOnsFace = positive(input.ticket?.add_ons_face_total)
  if (percent === 0) {
    return { percent: 0, amount: 0, currency: input.currency, face_amount: 0, add_ons_face_amount: 0 }
  }
  return {
    percent,
    amount: round2(positive(input.base) * share),
    currency: input.currency,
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
    face_amount: face,
    add_ons_face_amount: num(r.add_ons_face_amount) ?? 0,
  }
}
