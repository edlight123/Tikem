interface RefundResult {
  success: boolean
  error?: string
  refundId?: string
}

function getStripe() {
  if (!process.env.STRIPE_SECRET_KEY) {
    return null
  }
  const stripe = require('stripe')
  return stripe(process.env.STRIPE_SECRET_KEY)
}

export async function processStripeRefund(
  paymentIntentId: string,
  amount?: number,
  options?: { reverseTransfer?: boolean; refundApplicationFee?: boolean; idempotencyKey?: string }
): Promise<RefundResult> {
  try {
    const stripe = getStripe()

    if (!stripe) {
      return { success: false, error: 'Stripe not configured' }
    }

    const refundParams: any = {
      payment_intent: paymentIntentId,
    }

    // If amount is specified, do partial refund
    if (amount) {
      refundParams.amount = Math.round(amount * 100) // Convert to cents
    }

    // Ticket sales in US/CA/FR are DESTINATION CHARGES: the money already sat in
    // the organizer's connected account. Without these two flags a refund is paid
    // out of the PLATFORM balance while the organizer keeps the sale — Tikèm
    // absorbing a refund it never received. reverse_transfer pulls the funds back
    // from the connected account; refund_application_fee returns our cut too, so
    // we don't profit from a cancelled event. reverse_transfer is PROPORTIONAL
    // (refund / charge), so it is only exact when the whole charge goes back;
    // a refund that keeps Tikèm's fee reverses the organizer's exact share
    // separately (reverseTransferShare).
    if (options?.reverseTransfer) {
      refundParams.reverse_transfer = true
    }
    if (options?.refundApplicationFee) {
      refundParams.refund_application_fee = true
    }

    // An idempotency key makes a retry after a lost Firestore write return the
    // SAME refund instead of issuing a second one. Several tickets of one order
    // share a PaymentIntent and are refunded as partial amounts, so without it a
    // retry could pull one ticket's money back twice.
    const refund = options?.idempotencyKey
      ? await stripe.refunds.create(refundParams, { idempotencyKey: options.idempotencyKey })
      : await stripe.refunds.create(refundParams)

    return {
      success: true,
      refundId: refund.id
    }
  } catch (error: any) {
    console.error('Stripe refund error:', error)
    return {
      success: false,
      error: error.message || 'Failed to process Stripe refund'
    }
  }
}

export type TransferReversalResult =
  | {
      success: true
      transferId: string
      /** Null when nothing was left to reverse on the transfer. */
      reversalId: string | null
      /** What was actually pulled back (minor units, the transfer's currency). */
      amountMinor: number
      /** True when a reversal for this ticket already existed (a retry after a lost response). */
      alreadyReversed: boolean
    }
  | { success: false; error: string; transferId: string | null }

export const TRANSFER_REVERSAL_KEY_PREFIX = 'tikra-ticket-reversal-'

/**
 * Pull back EXACTLY `amountMinor` from the organizer's connected account for one
 * ticket of a destination charge (lib/tickets/transferReversal.ts).
 *
 * Why not `reverse_transfer: true` on the refund: Stripe then reverses the
 * transfer in PROPORTION to refund / charge. When Tikèm keeps its fee the
 * refund is smaller than the charge, so the proportional reversal pulls back
 * less than the organizer's face share, and Tikèm's balance pays the gap.
 *
 * Safe to call again for the same ticket:
 *   - a reversal already carrying this ticket's id in its metadata is found
 *     first and returned (a retry after a lost response never reverses twice,
 *     even outside Stripe's 24h idempotency window)
 *   - the create call carries `idempotencyKey` (stable per ticket and attempt)
 *   - the amount is capped at what is still reversible on the transfer
 *
 * The transfer is found from the charge (`charge.transfer`), through the
 * PaymentIntent's `latest_charge`.
 */
export async function reverseTransferShare(input: {
  paymentIntentId: string
  amountMinor: number
  /** The charged currency (the transfer's currency on a destination charge). */
  currency: string
  ticketId: string
  idempotencyKey: string
  metadata?: Record<string, string>
}): Promise<TransferReversalResult> {
  const stripe = getStripe()
  if (!stripe) return { success: false, error: 'Stripe not configured', transferId: null }
  let transferId: string | null = null
  try {
    const pi = await stripe.paymentIntents.retrieve(input.paymentIntentId, { expand: ['latest_charge'] })
    let charge: any = pi?.latest_charge ?? null
    if (typeof charge === 'string') charge = await stripe.charges.retrieve(charge)
    const transferRef = charge?.transfer ?? null
    transferId = typeof transferRef === 'string' ? transferRef : transferRef?.id ?? null
    if (!transferId) return { success: false, error: 'no_transfer_on_charge', transferId: null }

    const transfer = await stripe.transfers.retrieve(transferId)
    if (String(transfer?.currency || '').toLowerCase() !== String(input.currency || '').toLowerCase()) {
      return { success: false, error: `currency_mismatch:${transfer?.currency}`, transferId }
    }

    const existing = await stripe.transfers.listReversals(transferId, { limit: 100 })
    const mine = (existing?.data ?? []).find((r: any) => r?.metadata?.tikra_ticket_id === input.ticketId)
    if (mine) {
      return { success: true, transferId, reversalId: mine.id, amountMinor: Number(mine.amount) || 0, alreadyReversed: true }
    }

    const remaining = Math.max(0, (Number(transfer.amount) || 0) - (Number(transfer.amount_reversed) || 0))
    const amount = Math.min(Math.max(0, Math.round(input.amountMinor)), remaining)
    if (amount <= 0) return { success: true, transferId, reversalId: null, amountMinor: 0, alreadyReversed: false }

    const reversal = await stripe.transfers.createReversal(
      transferId,
      { amount, metadata: { ...(input.metadata || {}), tikra_ticket_id: input.ticketId } },
      { idempotencyKey: input.idempotencyKey }
    )
    return { success: true, transferId, reversalId: reversal?.id ?? null, amountMinor: amount, alreadyReversed: false }
  } catch (error: any) {
    console.error('Stripe transfer reversal error:', input.paymentIntentId, error?.message)
    return { success: false, error: error?.message || 'Failed to reverse the transfer', transferId }
  }
}

/**
 * Whether a PaymentIntent was a DESTINATION charge (money sent on to an
 * organizer's connected account). Returns null when Stripe can't be asked.
 *
 * Exists because a ticket's `payment_method` is not a reliable witness:
 * /api/tickets/create-from-payment used to write 'stripe' for every sale, so a
 * destination charge fulfilled by that path looks like a platform charge, and
 * refunding it without reverse_transfer would pay the buyer out of Tikèm's
 * balance while the organizer kept the sale.
 */
export async function isDestinationCharge(paymentIntentId: string): Promise<boolean | null> {
  const stripe = getStripe()
  if (!stripe) return null
  try {
    const pi = await stripe.paymentIntents.retrieve(paymentIntentId)
    return Boolean(pi?.transfer_data?.destination)
  } catch (error) {
    console.error('Stripe PaymentIntent lookup failed:', paymentIntentId, error)
    return null
  }
}

export async function processMonCashRefund(
  transactionId: string,
  amount: number
): Promise<RefundResult> {
  // MonCash API doesn't have automatic refunds
  // Refunds are typically processed manually by the merchant
  // Return success and let organizer handle manually
  
  return {
    success: true,
    error: 'MonCash refunds require manual processing. Please process this refund through your MonCash dashboard.'
  }
}
