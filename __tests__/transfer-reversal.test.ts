/**
 * @jest-environment node
 *
 * Fee-kept refunds on a DESTINATION charge reverse the organizer's EXACT share
 * (lib/tickets/transferReversal.ts), with the Stripe SDK mocked:
 *
 *   $100 ticket + $10 Tikèm service fee (charge $110, application fee $10, so
 *   $100 was transferred to the organizer). The holder cancels:
 *     100%  buyer gets $100, the organizer gives back $100, Tikèm keeps $10
 *     50%   buyer gets $50,  the organizer gives back $50,  Tikèm keeps $10
 *   Tikèm absorbs the Stripe processing cost either way (nothing is deducted
 *   from the buyer for it).
 *
 * Also pinned: no proportional reverse_transfer on those refunds, the reversal
 * failing then being retried (once, never twice), idempotent double calls,
 * a lost reversal response, a transfer with less left than the share, and the
 * event-cancellation path keeping reverse_transfer + refund_application_fee
 * (the whole charge goes back, so proportional is exact).
 */
import { FakeFirestore } from './helpers/fakeFirestore'

const db = new FakeFirestore()
jest.mock('@/lib/firebase/admin', () => ({
  get adminDb() {
    return db
  },
}))

const transfer = { id: 'tr_1', amount: 10_000, amount_reversed: 0, currency: 'cad' }
const reversals: any[] = []
const stripe = {
  refunds: { create: jest.fn(async (params: any, _opts?: any) => ({ id: 're_1', amount: params.amount })) },
  paymentIntents: {
    retrieve: jest.fn(async (id: string) => ({
      id,
      transfer_data: { destination: 'acct_org' },
      latest_charge: { id: 'ch_1', transfer: 'tr_1' },
    })),
  },
  charges: { retrieve: jest.fn(async (id: string) => ({ id, transfer: 'tr_1' })) },
  transfers: {
    retrieve: jest.fn(async () => ({ ...transfer })),
    listReversals: jest.fn(async () => ({ data: reversals.map((r) => ({ ...r })) })),
    createReversal: jest.fn(async (_id: string, params: any, _opts: any) => {
      const r = { id: `trr_${reversals.length + 1}`, amount: params.amount, metadata: params.metadata }
      reversals.push(r)
      transfer.amount_reversed += params.amount
      return r
    }),
  },
}
jest.mock('stripe', () => () => stripe, { virtual: true })

jest.mock('@/lib/promoters', () => ({ reversePromoterSaleForTicket: async () => false }))
jest.mock('@/lib/payouts/organizer-debt', () => ({ syncEventDeficitAfterRefund: async () => undefined }))
jest.mock('@/lib/tickets/inventoryShards', () => ({ releaseSeats: async () => ({ released: true }) }))
jest.mock('@/lib/waitlist', () => ({ notifyWaitlistForEvent: async () => undefined }))
jest.mock('@/lib/email-templates/selfCancel', () => ({ sendSelfCancelEmails: async () => undefined }))
jest.mock('@/lib/tickets/refundApprovalPolicy', () => ({
  eventRefundsRequireAdminApproval: async () => false,
  COUNTRY_MANUAL_APPROVAL: 'country_manual_approval',
  SHORTFALL_REVIEW: 'shortfall',
}))

import { selfCancelTicket } from '@/lib/tickets/selfCancel'
import { refundTicket } from '@/lib/tickets/refundExecution'
import {
  listPendingTransferReversals,
  resumePendingTransferReversals,
  reverseOrganizerShare,
  TRANSFER_REVERSALS,
} from '@/lib/tickets/transferReversal'

const H = 3_600_000
const START = Date.parse('2026-12-12T19:00:00Z')
const APPLICATION_FEE = 1_000

function seedTicket(id = 't1', extra: Record<string, any> = {}) {
  db.write(`tickets/${id}`, {
    event_id: 'ev1',
    attendee_id: 'u1',
    status: 'valid',
    payment_method: 'stripe_connect',
    payment_id: 'pi_1',
    reservation_id: 'stripe_pi_1',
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
const ticket = (id = 't1') => db.store.get(`tickets/${id}`) as Record<string, any>
const reversalDoc = (id = 't1') => db.store.get(`${TRANSFER_REVERSALS}/${id}`) as Record<string, any>

/** Tikèm's net on the sale after the refund: its fee, minus what it refunded, plus what it pulled back. */
function tikraNetMinor(): number {
  const refunded = stripe.refunds.create.mock.calls.reduce((s: number, [p]: any[]) => s + p.amount, 0)
  const reversed = reversals.reduce((s, r) => s + r.amount, 0)
  return APPLICATION_FEE - refunded + reversed
}

beforeAll(() => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_x'
})

beforeEach(() => {
  db.store.clear()
  db.write('events/ev1', { title: 'Gala', organizer_id: 'org_1', start_datetime: new Date(START).toISOString(), currency: 'CAD' })
  transfer.amount = 10_000
  transfer.amount_reversed = 0
  reversals.length = 0
  jest.clearAllMocks()
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  jest.spyOn(console, 'info').mockImplementation(() => undefined)
})
afterEach(() => jest.restoreAllMocks())

describe('$100 + $10 fee, the holder cancels', () => {
  it.each([
    [100, START - 200 * H, 10_000],
    [50, START - 48 * H, 5_000],
  ])('%i%%: the buyer and the organizer both move exactly the share; Tikèm keeps its fee', async (_pct, nowMs, minor) => {
    seedTicket()
    const res = await selfCancelTicket({ ticketId: 't1', userId: 'u1', expectedAmount: minor / 100, nowMs })
    expect(res).toMatchObject({ ok: true, outcome: 'refunded', amount: minor / 100 })

    // The buyer: the share of the ticket price, nothing deducted for processing.
    expect(stripe.refunds.create).toHaveBeenCalledTimes(1)
    const [params, opts] = stripe.refunds.create.mock.calls[0] as any[]
    expect(params).toEqual({ payment_intent: 'pi_1', amount: minor })
    expect(params.reverse_transfer).toBeUndefined()
    expect(params.refund_application_fee).toBeUndefined()
    expect(opts).toEqual({ idempotencyKey: 'tikem-ticket-refund-t1' })

    // The organizer: exactly the face share, from the charge's transfer.
    expect(stripe.transfers.createReversal).toHaveBeenCalledTimes(1)
    const [trId, rParams, rOpts] = stripe.transfers.createReversal.mock.calls[0] as any[]
    expect(trId).toBe('tr_1')
    expect(rParams).toMatchObject({ amount: minor, metadata: { tikra_ticket_id: 't1', tikra_refund_id: 're_1' } })
    expect(rOpts).toEqual({ idempotencyKey: 'tikra-ticket-reversal-t1-0' })

    // Tikèm: keeps its $10 (the Stripe cost is its own to absorb).
    expect(tikraNetMinor()).toBe(APPLICATION_FEE)

    expect(ticket()).toMatchObject({
      status: 'refunded',
      refund_amount: minor / 100,
      refund_face_amount: minor / 100,
      refund_id: 're_1',
      refund_transfer_id: 'tr_1',
      refund_reversal_id: 'trr_1',
      refund_reversal_status: 'reversed',
      refund_reversal_amount_minor: minor,
      refund_reversed_minor: minor,
    })
    expect(reversalDoc()).toMatchObject({ status: 'reversed', amount_minor: minor, reversed_minor: minor, shortfall_minor: 0 })
  })

  it('an organizer refund that keeps the fee also reverses exactly the face, not 100/110 of the transfer', async () => {
    seedTicket()
    const res = await refundTicket('t1', {
      reason: 'organizer_refund',
      actorId: 'org_1',
      event: { id: 'ev1', title: 'Gala', organizer_id: 'org_1', country: 'CA' },
      onFailure: 'release',
    })
    expect(res).toMatchObject({ outcome: 'refunded', amount: 100 })
    expect(stripe.refunds.create.mock.calls[0][0]).toEqual({ payment_intent: 'pi_1', amount: 10_000 })
    // Proportional would have been 10_000 × 100/110 = 9_091: Tikèm would pay the 909 gap.
    expect(stripe.transfers.createReversal.mock.calls[0][1]).toMatchObject({ amount: 10_000 })
    expect(tikraNetMinor()).toBe(APPLICATION_FEE)
  })
})

describe('recovery', () => {
  it('the reversal failing leaves the ticket refunded and owed; a retry pulls it back once', async () => {
    seedTicket()
    stripe.transfers.createReversal.mockRejectedValueOnce(new Error('insufficient_funds'))
    const res = await selfCancelTicket({ ticketId: 't1', userId: 'u1', expectedAmount: 100, nowMs: START - 200 * H })
    // The buyer is refunded regardless; the money already left.
    expect(res).toMatchObject({ ok: true, outcome: 'refunded', amount: 100 })
    expect(ticket()).toMatchObject({
      status: 'refunded',
      refund_status: 'approved',
      // Owed in every payout engine while the reversal waits.
      refund_face_amount: 100,
      refund_id: 're_1',
      refund_reversal_status: 'needs_reversal',
      refund_reversal_error: 'insufficient_funds',
    })
    expect(reversalDoc()).toMatchObject({ status: 'needs_reversal', failures: 1, last_error: 'insufficient_funds', refund_id: 're_1' })
    expect(await listPendingTransferReversals()).toEqual([
      expect.objectContaining({ ticketId: 't1', amountMinor: 10_000, currency: 'CAD', failures: 1, error: 'insufficient_funds' }),
    ])

    // The release cron's retry: a NEW key (the failed one may be cached by Stripe), one reversal.
    const out = await resumePendingTransferReversals()
    expect(out).toEqual({ attempted: 1, reversed: 1, stillPending: 0 })
    expect(stripe.transfers.createReversal).toHaveBeenCalledTimes(2)
    expect(stripe.transfers.createReversal.mock.calls[1][2]).toEqual({ idempotencyKey: 'tikra-ticket-reversal-t1-1' })
    expect(reversals).toHaveLength(1)
    expect(reversalDoc()).toMatchObject({ status: 'reversed', reversal_id: 'trr_1', reversed_minor: 10_000 })
    expect(ticket()).toMatchObject({ refund_reversal_status: 'reversed', refund_reversal_id: 'trr_1', refund_reversal_error: null })
    expect(await listPendingTransferReversals()).toEqual([])

    // Nothing left to do: another run moves nothing, and the buyer was refunded once.
    expect(await resumePendingTransferReversals()).toEqual({ attempted: 0, reversed: 0, stillPending: 0 })
    expect(stripe.refunds.create).toHaveBeenCalledTimes(1)
    expect(tikraNetMinor()).toBe(APPLICATION_FEE)
  })

  it('a lost reversal response is found by its ticket id on the retry, never sent twice', async () => {
    seedTicket()
    stripe.transfers.createReversal.mockImplementationOnce(async (_id: string, params: any) => {
      // Stripe made it, the response never arrived.
      reversals.push({ id: 'trr_lost', amount: params.amount, metadata: params.metadata })
      transfer.amount_reversed += params.amount
      throw new Error('ECONNRESET')
    })
    await selfCancelTicket({ ticketId: 't1', userId: 'u1', expectedAmount: 100, nowMs: START - 200 * H })
    expect(reversalDoc()).toMatchObject({ status: 'needs_reversal' })
    await resumePendingTransferReversals()
    expect(stripe.transfers.createReversal).toHaveBeenCalledTimes(1)
    expect(reversals).toHaveLength(1)
    expect(reversalDoc()).toMatchObject({ status: 'reversed', reversal_id: 'trr_lost', reversed_minor: 10_000 })
  })
})

describe('idempotent', () => {
  const input = { ticketId: 't1', paymentIntentId: 'pi_1', refundId: 're_1', amountMinor: 10_000, currency: 'CAD', eventId: 'ev1' }
  it('a double call reverses once', async () => {
    const [a, b] = [await reverseOrganizerShare(input), await reverseOrganizerShare(input)]
    expect(a.status).toBe('reversed')
    expect(b).toMatchObject({ status: 'reversed', reversal_id: 'trr_1' })
    expect(stripe.transfers.createReversal).toHaveBeenCalledTimes(1)
  })

  it('a double self-cancel moves money once', async () => {
    seedTicket()
    await selfCancelTicket({ ticketId: 't1', userId: 'u1', expectedAmount: 100, nowMs: START - 200 * H })
    const again = await selfCancelTicket({ ticketId: 't1', userId: 'u1', expectedAmount: 100, nowMs: START - 200 * H })
    expect(again.ok).toBe(false)
    expect(stripe.refunds.create).toHaveBeenCalledTimes(1)
    expect(stripe.transfers.createReversal).toHaveBeenCalledTimes(1)
  })

  it('never reverses more than the transfer still holds (the gap is recorded for an admin)', async () => {
    transfer.amount_reversed = 9_500
    const rec = await reverseOrganizerShare(input)
    expect(stripe.transfers.createReversal.mock.calls[0][1]).toMatchObject({ amount: 500 })
    expect(rec).toMatchObject({ status: 'reversed', reversed_minor: 500, shortfall_minor: 9_500 })
  })
})

it('event cancellation returns the whole charge: reverse_transfer + refund_application_fee, no separate reversal', async () => {
  seedTicket()
  const res = await refundTicket('t1', {
    reason: 'event_cancelled',
    actorId: 'admin_1',
    event: { id: 'ev1', title: 'Gala', organizer_id: 'org_1', country: 'CA' },
    onFailure: 'hold',
    cancellation: true,
  })
  expect(res).toMatchObject({ outcome: 'refunded', amount: 110 })
  expect(stripe.refunds.create.mock.calls[0][0]).toEqual({
    payment_intent: 'pi_1',
    amount: 11_000,
    reverse_transfer: true,
    refund_application_fee: true,
  })
  expect(stripe.transfers.createReversal).not.toHaveBeenCalled()
  expect(reversalDoc()).toBeUndefined()
})
