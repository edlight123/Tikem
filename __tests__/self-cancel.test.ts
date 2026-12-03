/**
 * @jest-environment node
 *
 * A ticket holder cancels their own ticket (lib/tickets/selfCancel.ts):
 *  - the fee table (owner decision 2026-11-27, revised): the ticket price
 *    before the deadline (Tikèm's service fee kept, NO processing deduction),
 *    the partial percentage, nothing after; the organizer gives back exactly
 *    the policy's share of the face value, reversed exactly (no reverse_transfer:
 *    transfer-reversal.test.ts pins the Stripe calls)
 *  - the policy is the one SNAPSHOTTED on the ticket, not the event's current one
 *  - idempotent: a double tap or retry moves money once (claim + Stripe key)
 *  - the quote the holder confirmed is binding ('quote_changed' otherwise)
 *  - a zero refund still frees the seat and keeps the sale with the organizer
 *  - free tickets: cancel = release the spot
 *  - the waitlist is offered the seat; the payout cron's add-on maths reads
 *    the share actually refunded
 */
import { FakeFirestore } from './helpers/fakeFirestore'

const db = new FakeFirestore()
jest.mock('@/lib/firebase/admin', () => ({
  get adminDb() {
    return db
  },
}))

const processStripeRefund = jest.fn()
const reverseTransferShare = jest.fn()
jest.mock('@/lib/refunds', () => ({
  isDestinationCharge: async () => true,
  processStripeRefund: (...args: any[]) => processStripeRefund(...args),
  reverseTransferShare: (...args: any[]) => reverseTransferShare(...args),
  TRANSFER_REVERSAL_KEY_PREFIX: 'tikem-ticket-reversal-',
}))
jest.mock('@/lib/promoters', () => ({ reversePromoterSaleForTicket: async () => false }))
jest.mock('@/lib/payouts/organizer-debt', () => ({ syncEventDeficitAfterRefund: async () => undefined }))
const releaseSeats = jest.fn(async (_p: any) => ({ released: true }))
jest.mock('@/lib/tickets/inventoryShards', () => ({ releaseSeats: (p: any) => releaseSeats(p) }))
const notifyWaitlistForEvent = jest.fn(async (_id: string) => ({ eventId: _id, state: 'open', notified: 1 }))
jest.mock('@/lib/waitlist', () => ({ notifyWaitlistForEvent: (id: string) => notifyWaitlistForEvent(id) }))
const sendSelfCancelEmails = jest.fn(async (_x: any) => undefined)
jest.mock('@/lib/email-templates/selfCancel', () => ({ sendSelfCancelEmails: (x: any) => sendSelfCancelEmails(x) }))
const requiresApproval = jest.fn(async () => false)
jest.mock('@/lib/tickets/refundApprovalPolicy', () => ({
  eventRefundsRequireAdminApproval: () => requiresApproval(),
  COUNTRY_MANUAL_APPROVAL: 'country_manual_approval',
  SHORTFALL_REVIEW: 'shortfall',
}))

// The organizer's balance (mobile money is coverage-gated): nothing withdrawn yet.
jest.mock('@/lib/tickets/refundCoverage', () => ({
  ...jest.requireActual('@/lib/tickets/refundCoverage'),
  loadRefundCoverageContext: async (eventId: string) => ({ eventId, input: { event: { currency: 'HTG' }, ledger: null } }),
}))

import { quoteSelfCancel, selfCancelTicket } from '@/lib/tickets/selfCancel'
import { selfCancelTerms } from '@/lib/tickets/selfCancelTerms'
import { refundTicket } from '@/lib/tickets/refundExecution'

const H = 3_600_000
const START = Date.parse('2026-12-12T19:00:00Z')
const event = { title: 'Gala', organizer_id: 'org_1', start_datetime: new Date(START).toISOString(), timezone: 'America/Vancouver', currency: 'CAD' }

function seedTicket(id: string, extra: Record<string, any> = {}) {
  db.write(`tickets/${id}`, {
    event_id: 'ev1',
    attendee_id: 'u1',
    user_id: 'u1',
    status: 'valid',
    payment_method: 'stripe_connect',
    payment_id: 'pi_1',
    reservation_id: 'stripe_pi_1',
    tier_id: 'ga',
    price_paid: 100,
    currency: 'CAD',
    original_currency: 'CAD',
    charged_amount: 110,
    charged_currency: 'CAD',
    buyer_fee_charged_amount: 10,
    fee_incidence: 'buyer',
    refund_policy: { v: 1, kind: 'standard', full_until_hours: 168, partial: [{ until_hours: 24, percent: 50 }] },
    ...extra,
  })
}
const ticket = (id: string) => db.store.get(`tickets/${id}`) as Record<string, any>

beforeEach(() => {
  db.store.clear()
  db.write('events/ev1', event)
  db.write('stripe_orders/pi_1', { quantity: 2 })
  requiresApproval.mockReset()
  requiresApproval.mockResolvedValue(false)
  processStripeRefund.mockReset()
  processStripeRefund.mockResolvedValue({ success: true, refundId: 're_1' })
  reverseTransferShare.mockReset()
  reverseTransferShare.mockImplementation(async (i: any) => ({
    success: true,
    transferId: 'tr_1',
    reversalId: 'trr_1',
    amountMinor: i.amountMinor,
    alreadyReversed: false,
  }))
  releaseSeats.mockClear()
  notifyWaitlistForEvent.mockClear()
  sendSelfCancelEmails.mockClear()
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  jest.spyOn(console, 'info').mockImplementation(() => undefined)
})
afterEach(() => jest.restoreAllMocks())

describe('the fee table (selfCancelTerms)', () => {
  // $100 ticket + $10 Tikèm service fee: base (charge less the service fee) = 100.
  const t = { payment_method: 'stripe_connect', price_paid: 100, charged_amount: 110 }
  it('before the deadline: the ticket price; the service fee is kept, card processing is NOT deducted', () => {
    expect(selfCancelTerms({ ticket: t, base: 100, currency: 'CAD', percent: 100 })).toEqual({
      percent: 100,
      amount: 100,
      currency: 'CAD',
      face_amount: 100,
      add_ons_face_amount: 0,
    })
  })
  it('a partial window: the percentage of the price, nothing else taken', () => {
    expect(selfCancelTerms({ ticket: t, base: 100, currency: 'CAD', percent: 50 })).toMatchObject({
      amount: 50,
      face_amount: 50,
    })
  })
  it('after the deadline: nothing, and the organizer keeps the whole face', () => {
    expect(selfCancelTerms({ ticket: t, base: 100, currency: 'CAD', percent: 0 })).toMatchObject({
      amount: 0,
      face_amount: 0,
    })
  })
  it('a small ticket still gets its share back (no processing fee to eat it)', () => {
    const cheap = { payment_method: 'stripe', price_paid: 2, charged_amount: 2 }
    expect(selfCancelTerms({ ticket: cheap, base: 2, currency: 'CAD', percent: 10 })).toMatchObject({ amount: 0.2, face_amount: 0.2 })
  })
  it('the first ticket of an order returns its add-ons by the same share', () => {
    const first = { ...t, add_ons_face_total: 20, charged_amount: 132, buyer_fee_charged_amount: 12 }
    expect(selfCancelTerms({ ticket: first, base: 120, currency: 'CAD', percent: 50 })).toMatchObject({
      amount: 60,
      face_amount: 50,
      add_ons_face_amount: 10,
    })
  })
})

describe('quoteSelfCancel', () => {
  it('uses the policy snapshotted on the ticket, not the event current one', () => {
    seedTicket('t1')
    const now = START - 48 * H // inside the 50% window of the SNAPSHOT
    const ev = { ...event, refund_policy: { v: 1, kind: 'none', full_until_hours: 0, partial: [] } }
    const q = quoteSelfCancel(ticket('t1'), ev, { nowMs: now })
    expect(q).toMatchObject({ ok: true, kind: 'paid', terms: { percent: 50, amount: 50 } })
  })
  it('a ticket with no snapshot never gets the permissive default: refused when the event has no policy either', () => {
    seedTicket('t1', { refund_policy: undefined })
    expect(quoteSelfCancel(ticket('t1'), event, { nowMs: START - 200 * H })).toEqual({ ok: false, code: 'not_cancellable' })
    // A malformed snapshot is no snapshot.
    seedTicket('t1', { refund_policy: { v: 1, kind: 'standard', full_until_hours: -5, partial: [] } })
    expect(quoteSelfCancel(ticket('t1'), event, { nowMs: START - 200 * H })).toEqual({ ok: false, code: 'not_cancellable' })
  })
  it('an event with no policy: a free ticket can still be given back to free the seat', () => {
    seedTicket('t1', { refund_policy: null, payment_method: 'free', price_paid: 0, charged_amount: 0 })
    expect(quoteSelfCancel(ticket('t1'), event, { nowMs: START - 2 * H })).toMatchObject({ ok: true, kind: 'free' })
  })
  it.each([
    ['the unset marker', 'unset'],
    ['null', null],
  ])('sold with no policy (%s) is final: a policy added to the event later never applies', (_l, stamp) => {
    seedTicket('t1', { refund_policy: stamp })
    const week = { ...event, refund_policy: { v: 1, kind: 'standard', full_until_hours: 168, partial: [] } }
    expect(quoteSelfCancel(ticket('t1'), week, { nowMs: START - 200 * H })).toEqual({ ok: false, code: 'not_cancellable' })
  })
  it('legacy: a ticket with NO refund_policy field at all falls back to the event current policy', () => {
    seedTicket('t1')
    const legacy = { ...ticket('t1') }
    delete legacy.refund_policy
    const week = { ...event, refund_policy: { v: 1, kind: 'standard', full_until_hours: 168, partial: [] } }
    expect(quoteSelfCancel(legacy, week, { nowMs: START - 200 * H })).toMatchObject({ ok: true, terms: { percent: 100 } })
  })
  it('a ticket with no snapshot falls back to the event CURRENT policy when the organizer set one', () => {
    seedTicket('t1', { refund_policy: undefined })
    const strict = { ...event, refund_policy: { v: 1, kind: 'none', full_until_hours: 0, partial: [] } }
    expect(quoteSelfCancel(ticket('t1'), strict, { nowMs: START - 200 * H })).toMatchObject({ ok: true, terms: { percent: 0, amount: 0 } })
    const week = { ...event, refund_policy: { v: 1, kind: 'standard', full_until_hours: 168, partial: [] } }
    expect(quoteSelfCancel(ticket('t1'), week, { nowMs: START - 200 * H })).toMatchObject({ terms: { percent: 100 } })
    expect(quoteSelfCancel(ticket('t1'), week, { nowMs: START - 100 * H })).toMatchObject({ terms: { percent: 0 } })
  })
  it.each([
    ['checked in', { checked_in: true }, 'checked_in'],
    ['already refunded', { status: 'refunded' }, 'not_live'],
    ['a refund already requested', { refund_status: 'requested' }, 'refund_in_progress'],
    ['a refund in flight', { refund_status: 'processing' }, 'refund_in_progress'],
    ['a transferred ticket', { transfer_count: 1 }, 'transferred'],
    ['pay at the door', { payment_method: 'pay_at_door' }, 'not_cancellable'],
    ['a printed ticket sold for cash', { payment_method: 'physical', price_paid: 0, charged_amount: 0 }, 'not_cancellable'],
    ['a cash sale', { funds_rail: 'cash' }, 'not_cancellable'],
  ])('refuses %s', (_l, extra, code) => {
    seedTicket('t1', extra)
    expect(quoteSelfCancel(ticket('t1'), event, { nowMs: START - 200 * H })).toEqual({ ok: false, code })
  })
  it('refuses once the event has started, and for a cancelled event', () => {
    seedTicket('t1')
    expect(quoteSelfCancel(ticket('t1'), event, { nowMs: START })).toEqual({ ok: false, code: 'event_started' })
    expect(quoteSelfCancel(ticket('t1'), { ...event, status: 'cancelled' }, { nowMs: START - 200 * H })).toEqual({
      ok: false,
      code: 'event_cancelled',
    })
  })
})

describe('selfCancelTicket: paid, money back', () => {
  it('refunds the ticket price, reverses exactly the organizer share, keeps the fee, frees the seat', async () => {
    seedTicket('t1')
    const now = START - 200 * H
    const res = await selfCancelTicket({ ticketId: 't1', userId: 'u1', expectedAmount: 100, nowMs: now })
    expect(res).toMatchObject({ ok: true, outcome: 'refunded', amount: 100, currency: 'CAD' })
    expect(processStripeRefund).toHaveBeenCalledTimes(1)
    // No proportional reverse_transfer: the exact share is reversed separately.
    expect(processStripeRefund).toHaveBeenCalledWith('pi_1', 100, {
      reverseTransfer: false,
      refundApplicationFee: false,
      idempotencyKey: 'tikem-ticket-refund-t1',
    })
    expect(reverseTransferShare).toHaveBeenCalledTimes(1)
    expect(reverseTransferShare).toHaveBeenCalledWith(
      expect.objectContaining({ paymentIntentId: 'pi_1', amountMinor: 10_000, currency: 'CAD', ticketId: 't1' })
    )
    expect(ticket('t1')).toMatchObject({
      status: 'refunded',
      refund_status: 'approved',
      refund_amount: 100,
      refund_face_amount: 100,
      refund_addons_face_amount: 0,
      refund_fee_policy: 'retained',
      refund_source: 'attendee_cancel',
      self_cancel_terms: { percent: 100, amount: 100, face_amount: 100 },
      refund_id: 're_1',
      refund_reversal_status: 'reversed',
      refund_transfer_id: 'tr_1',
      refund_reversal_id: 'trr_1',
      refund_reversal_amount_minor: 10_000,
    })
    expect(ticket('t1').seat_returned_at).toBeTruthy()
    expect(releaseSeats).toHaveBeenCalledWith(expect.objectContaining({ reservationId: 'stripe_pi_1', quantity: 1 }))
    expect(notifyWaitlistForEvent).toHaveBeenCalledWith('ev1')
    expect(sendSelfCancelEmails).toHaveBeenCalledTimes(1)
  })

  it('a partial window refunds the percentage and the organizer gives back only that share', async () => {
    seedTicket('t1')
    const res = await selfCancelTicket({ ticketId: 't1', userId: 'u1', expectedAmount: 50, nowMs: START - 48 * H })
    expect(res).toMatchObject({ ok: true, outcome: 'refunded', amount: 50 })
    expect(ticket('t1')).toMatchObject({ refund_amount: 50, refund_face_amount: 50, refund_reversal_amount_minor: 5_000 })
    expect(reverseTransferShare).toHaveBeenCalledWith(expect.objectContaining({ amountMinor: 5_000 }))
  })

  it('is idempotent: a second tap moves no money (true races: self-cancel-race.test.ts)', async () => {
    seedTicket('t1')
    const now = START - 200 * H
    const a = await selfCancelTicket({ ticketId: 't1', userId: 'u1', expectedAmount: 100, nowMs: now })
    const again = await selfCancelTicket({ ticketId: 't1', userId: 'u1', expectedAmount: 100, nowMs: now })
    expect(a.ok).toBe(true)
    expect(again).toMatchObject({ ok: false, code: 'refund_in_progress' })
    expect(processStripeRefund).toHaveBeenCalledTimes(1)
    expect(releaseSeats).toHaveBeenCalledTimes(1)
  })

  it('a quote that no longer holds moves nothing and returns the new quote', async () => {
    seedTicket('t1')
    // The holder confirmed the full refund, but the 7-day deadline has passed.
    const res = await selfCancelTicket({ ticketId: 't1', userId: 'u1', expectedAmount: 100, nowMs: START - 100 * H })
    expect(res).toMatchObject({ ok: false, code: 'quote_changed', quote: { ok: true, terms: { percent: 50 } } })
    expect(processStripeRefund).not.toHaveBeenCalled()
    expect(ticket('t1').status).toBe('valid')
    expect(ticket('t1').refund_status).toBeUndefined()
  })

  it('Stripe refusing releases the claim: the ticket stays live and can be retried', async () => {
    seedTicket('t1')
    processStripeRefund.mockResolvedValue({ success: false, error: 'insufficient_funds' })
    const res = await selfCancelTicket({ ticketId: 't1', userId: 'u1', expectedAmount: 100, nowMs: START - 200 * H })
    expect(res).toMatchObject({ ok: false, code: 'failed' })
    expect(ticket('t1').status).toBe('valid')
    expect(ticket('t1').refund_status ?? null).toBeNull()
    expect(releaseSeats).not.toHaveBeenCalled()
    expect(notifyWaitlistForEvent).not.toHaveBeenCalled()
  })

  it('someone else cannot cancel it (same 404 as a missing ticket)', async () => {
    seedTicket('t1')
    expect(await selfCancelTicket({ ticketId: 't1', userId: 'intruder', nowMs: START - 200 * H })).toEqual({
      ok: false,
      code: 'not_found',
    })
    expect(await selfCancelTicket({ ticketId: 'nope', userId: 'u1', nowMs: START - 200 * H })).toEqual({ ok: false, code: 'not_found' })
  })
})

describe('selfCancelTicket: nothing back', () => {
  it('after the deadline: voids as a 0 refund, keeps the sale with the organizer, frees the seat', async () => {
    seedTicket('t1')
    const res = await selfCancelTicket({ ticketId: 't1', userId: 'u1', expectedAmount: 0, nowMs: START - 2 * H })
    expect(res).toMatchObject({ ok: true, outcome: 'refunded', amount: 0 })
    expect(processStripeRefund).not.toHaveBeenCalled()
    expect(ticket('t1')).toMatchObject({
      status: 'refunded',
      refund_status: 'approved',
      refund_amount: 0,
      refund_face_amount: 0,
      refund_addons_face_amount: 0,
      refund_fee_policy: 'retained',
      refund_source: 'attendee_cancel',
      cancelled_by_attendee: true,
    })
    expect(releaseSeats).toHaveBeenCalledTimes(1)
    expect(notifyWaitlistForEvent).toHaveBeenCalledWith('ev1')
  })

  it('"no refunds" still lets the holder free their spot', async () => {
    seedTicket('t1', { refund_policy: { v: 1, kind: 'none', full_until_hours: 0, partial: [] } })
    const res = await selfCancelTicket({ ticketId: 't1', userId: 'u1', expectedAmount: 0, nowMs: START - 500 * H })
    expect(res).toMatchObject({ ok: true, amount: 0 })
  })

  it('a holder who confirmed a refund is never cancelled for nothing', async () => {
    seedTicket('t1')
    const res = await selfCancelTicket({ ticketId: 't1', userId: 'u1', expectedAmount: 50, nowMs: START - 2 * H })
    expect(res).toMatchObject({ ok: false, code: 'quote_changed' })
    expect(ticket('t1').status).toBe('valid')
  })
})

describe('selfCancelTicket: free / RSVP', () => {
  it('cancel = release the spot, once', async () => {
    seedTicket('f1', {
      payment_method: 'free',
      price_paid: 0,
      charged_amount: 0,
      reservation_id: undefined,
      inventory_reservation_id: 'res_free_1',
    })
    const res = await selfCancelTicket({ ticketId: 'f1', userId: 'u1', nowMs: START - 1 * H })
    expect(res).toMatchObject({ ok: true, outcome: 'cancelled', amount: 0 })
    expect(ticket('f1')).toMatchObject({ status: 'cancelled', cancel_reason: 'attendee_cancelled', cancelled_by_attendee: true })
    expect(releaseSeats).toHaveBeenCalledWith(expect.objectContaining({ reservationId: 'res_free_1', quantity: 1 }))
    const again = await selfCancelTicket({ ticketId: 'f1', userId: 'u1', nowMs: START - 1 * H })
    expect(again).toEqual({ ok: false, code: 'not_live', quote: { ok: false, code: 'not_live' } })
    expect(releaseSeats).toHaveBeenCalledTimes(1)
  })
})

describe('a self-cancellation held for Tikèm review', () => {
  it('waits without moving money, then the approval executes exactly the confirmed terms', async () => {
    seedTicket('t1')
    requiresApproval.mockResolvedValue(true)
    const res = await selfCancelTicket({ ticketId: 't1', userId: 'u1', expectedAmount: 50, nowMs: START - 48 * H })
    expect(res).toMatchObject({ ok: true, outcome: 'review', amount: 50 })
    expect(processStripeRefund).not.toHaveBeenCalled()
    expect(ticket('t1')).toMatchObject({ refund_status: 'admin_review', self_cancel_terms: { percent: 50, amount: 50 } })
    // No seat back while held, so no waitlist offer yet.
    expect(notifyWaitlistForEvent).not.toHaveBeenCalled()

    // Approved days later (after the 50% window closed): the stamped terms stand.
    const approved = await refundTicket('t1', {
      reason: 'attendee_cancel',
      actorId: 'admin_1',
      event: { id: 'ev1', title: 'Gala', organizer_id: 'org_1' },
      onFailure: 'release',
      keepRefundReason: true,
      adminApprovedShortfall: { adminId: 'admin_1' },
    })
    expect(approved).toMatchObject({ outcome: 'refunded', amount: 50 })
    expect(processStripeRefund).toHaveBeenCalledWith('pi_1', 50, expect.objectContaining({ reverseTransfer: false }))
    expect(reverseTransferShare).toHaveBeenCalledWith(expect.objectContaining({ amountMinor: 5_000 }))
    expect(ticket('t1')).toMatchObject({ status: 'refunded', refund_face_amount: 50 })
  })
})

describe('the payout engines read what actually left the organizer', () => {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { ticketRefundedFaceMinor, ticketFactsFromDocs } = require('@/lib/payouts/availability')
  it('a 0 refund takes nothing out of gross; a 50% one takes half', () => {
    const base = { price_paid: 100, currency: 'CAD', status: 'refunded', refund_status: 'approved' }
    expect(ticketRefundedFaceMinor({ ...base, refund_face_amount: 0, refund_amount: 0 }, 'CAD')).toBe(0)
    expect(ticketRefundedFaceMinor({ ...base, refund_face_amount: 50, refund_amount: 50 }, 'CAD')).toBe(5000)
    expect(ticketFactsFromDocs([{ ...base, refund_face_amount: 0 }]).refundedMinor).toBe(0)
  })
})

describe('Tikèm rails', () => {
  it('MonCash: never reported as refunded; voided, queued for the team, seat back now', async () => {
    seedTicket('t1', {
      payment_method: 'moncash',
      funds_rail: 'moncash',
      payment_id: 'mc_1',
      transaction_id: 'mc_tx_1',
      reservation_id: 'mc_res_1',
      price_paid: 1000,
      currency: 'HTG',
      original_currency: 'HTG',
      charged_amount: 1100,
      charged_currency: 'HTG',
      buyer_fee_charged_amount: 100,
      buyer_fee_charged: 10000,
    })
    const q = quoteSelfCancel(ticket('t1'), event, { nowMs: START - 200 * H })
    expect(q).toMatchObject({ ok: true, kind: 'paid', rail: 'manual', terms: { percent: 100, amount: 1000 } })
    const res = await selfCancelTicket({ ticketId: 't1', userId: 'u1', expectedAmount: 1000, nowMs: START - 200 * H })
    expect(res).toMatchObject({ ok: true, outcome: 'queued', amount: 1000, rail: 'manual' })
    expect(processStripeRefund).not.toHaveBeenCalled()
    expect(reverseTransferShare).not.toHaveBeenCalled()
    expect(ticket('t1')).toMatchObject({ status: 'refund_pending', refund_status: 'manual_required', refund_source: 'attendee_cancel', refund_face_amount: 1000 })
    expect(db.store.get('manual_refund_queue/ticket_t1')).toMatchObject({ ticketId: 't1', amount: 1000, currency: 'HTG', method: 'moncash', status: 'pending' })
    expect(releaseSeats).toHaveBeenCalledTimes(1)
    expect(ticket('t1').seat_returned_at).toBeTruthy()
    expect(notifyWaitlistForEvent).toHaveBeenCalledWith('ev1')
  })

  it('Haiti card on the platform account (stripe_platform): refunded by Stripe, no transfer reversed', async () => {
    seedTicket('t1', { payment_method: 'stripe', funds_rail: 'stripe_platform', payment_intent_id: 'pi_1' })
    const res = await selfCancelTicket({ ticketId: 't1', userId: 'u1', expectedAmount: 100, nowMs: START - 200 * H })
    expect(res).toMatchObject({ ok: true, outcome: 'refunded', amount: 100, rail: 'card' })
    expect(processStripeRefund).toHaveBeenCalledWith('pi_1', 100, expect.objectContaining({ reverseTransfer: false, refundApplicationFee: false }))
    expect(reverseTransferShare).not.toHaveBeenCalled()
  })
})
