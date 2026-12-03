/**
 * @jest-environment node
 *
 * Self-cancellation under REAL transaction races (helpers/concurrentFirestore):
 * a holder tapping Cancel on two devices at once gets one cancellation, one
 * Stripe refund and one seat back, never two. Then the freed seat is offered
 * to the waitlist and sells again under the event-wide cap.
 */
import { createConcurrentFirestore } from './helpers/concurrentFirestore'

const mockFs = createConcurrentFirestore({ maxAttempts: 5 })
jest.mock('@/lib/firebase/admin', () => ({
  get adminDb() {
    return mockFs.db
  },
}))
process.env.INVENTORY_RETRY_BASE_MS = '1'

const processStripeRefund = jest.fn()
jest.mock('@/lib/refunds', () => ({
  isDestinationCharge: async () => true,
  processStripeRefund: (...args: any[]) => processStripeRefund(...args),
  reverseTransferShare: async (i: any) => ({ success: true, transferId: 'tr_1', reversalId: 'trr_1', amountMinor: i.amountMinor, alreadyReversed: false }),
  TRANSFER_REVERSAL_KEY_PREFIX: 'tikem-ticket-reversal-',
}))
jest.mock('@/lib/promoters', () => ({ reversePromoterSaleForTicket: async () => false }))
jest.mock('@/lib/payouts/organizer-debt', () => ({ syncEventDeficitAfterRefund: async () => undefined }))
const notifyWaitlistForEvent = jest.fn(async (_id: string) => undefined)
jest.mock('@/lib/waitlist', () => ({ notifyWaitlistForEvent: (id: string) => notifyWaitlistForEvent(id) }))
jest.mock('@/lib/email-templates/selfCancel', () => ({ sendSelfCancelEmails: async () => undefined }))
jest.mock('@/lib/tickets/refundApprovalPolicy', () => ({
  eventRefundsRequireAdminApproval: async () => false,
  COUNTRY_MANUAL_APPROVAL: 'country_manual_approval',
  SHORTFALL_REVIEW: 'shortfall',
}))

/* eslint-disable @typescript-eslint/no-var-requires */
const { selfCancelTicket } = require('@/lib/tickets/selfCancel')
const inventory = require('@/lib/tickets/inventory')
const holds = require('@/lib/tickets/seatHolds')
const shards = require('@/lib/tickets/inventoryShards')

const H = 3_600_000
const START = Date.parse('2026-12-12T19:00:00Z')

beforeEach(() => {
  mockFs.reset()
  processStripeRefund.mockReset()
  processStripeRefund.mockImplementation(async () => {
    await new Promise((r) => setImmediate(r))
    return { success: true, refundId: 're_1' }
  })
  notifyWaitlistForEvent.mockClear()
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
  jest.spyOn(console, 'info').mockImplementation(() => undefined)
  mockFs.seed('events/ev1', {
    title: 'Gala',
    organizer_id: 'org_1',
    start_datetime: new Date(START).toISOString(),
    capacity: 4,
    capacity_total: 2,
    tickets_sold: 0,
    enable_waitlist: true,
  })
})
afterEach(() => jest.restoreAllMocks())

async function sellTwo(paid: boolean) {
  const r = await inventory.reserveInventoryAtomic({ eventId: 'ev1', quantity: 2, tierIncrements: [] })
  expect(r.ok).toBe(true)
  for (const id of ['t1', 't2']) {
    mockFs.seed(`tickets/${id}`, {
      event_id: 'ev1',
      attendee_id: id === 't1' ? 'u1' : 'u2',
      status: 'valid',
      ...(paid
        ? {
            payment_method: 'stripe_connect',
            payment_id: `pi_${id}`,
            price_paid: 50,
            currency: 'CAD',
            charged_amount: 50,
            charged_currency: 'CAD',
            fee_incidence: 'organizer',
            refund_policy: { v: 1, kind: 'standard', full_until_hours: 24, partial: [] },
          }
        : { payment_method: 'free', price_paid: 0 }),
      reservation_id: r.reservationId,
    })
  }
}

it('two simultaneous paid cancels: one refund, one seat back', async () => {
  await sellTwo(true)
  // The ticket price (organizer absorbs the fee): 50 back, no processing deducted.
  const out = await Promise.all(
    [1, 2, 3].map(() => selfCancelTicket({ ticketId: 't1', userId: 'u1', expectedAmount: 50, nowMs: START - 48 * H }))
  )
  expect(out.filter((r: any) => r.ok)).toHaveLength(1)
  expect(processStripeRefund).toHaveBeenCalledTimes(1)
  expect((await shards.availabilityOf('ev1', shards.EVENT_BUCKET)).used).toBe(1)
  expect(mockFs.get('tickets/t1')).toMatchObject({ status: 'refunded', refund_amount: 50 })
})

it('two simultaneous free cancels: one seat back', async () => {
  await sellTwo(false)
  const out = await Promise.all([1, 2, 3].map(() => selfCancelTicket({ ticketId: 't2', userId: 'u2', nowMs: START - H })))
  expect(out.filter((r: any) => r.ok)).toHaveLength(1)
  expect((await shards.availabilityOf('ev1', shards.EVENT_BUCKET)).used).toBe(1)
})

it('the freed seat goes to the waitlist and sells again at the event-wide cap', async () => {
  await sellTwo(false)
  expect((await holds.createSeatHold({ eventId: 'ev1', quantity: 1, tierIncrements: [], source: 'card' })).ok).toBe(false)
  const res = await selfCancelTicket({ ticketId: 't1', userId: 'u1', nowMs: START - H })
  expect(res).toMatchObject({ ok: true, outcome: 'cancelled' })
  expect(notifyWaitlistForEvent).toHaveBeenCalledWith('ev1')
  expect((await holds.createSeatHold({ eventId: 'ev1', quantity: 1, tierIncrements: [], source: 'card' })).ok).toBe(true)
  expect((await holds.createSeatHold({ eventId: 'ev1', quantity: 1, tierIncrements: [], source: 'card', ownerKey: 'x' })).ok).toBe(false)
})
