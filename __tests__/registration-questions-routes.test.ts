/**
 * Server enforcement of registration questions (lib/registration-questions):
 *
 *  - POST /api/create-payment-intent refuses a paid order missing a required
 *    answer BEFORE any seat hold or PaymentIntent (so Apple Pay / Google Pay
 *    never open on an order that cannot complete), stages valid answers
 *    server-side and puts only the staging id on the intent.
 *  - POST /api/tickets/claim-free refuses a free claim / RSVP missing a required
 *    answer before anything is issued, and writes valid answers on the tickets.
 *
 * @jest-environment node
 */

const mockTiers: Record<string, any> = {}
const mockEvent: Record<string, any> = {}
const mockCreate = jest.fn(async (args: any) => ({ id: 'pi_test', client_secret: 'pi_test_secret', ...args }))
const mockStage = jest.fn(async (_input: any) => 'stage_1')
const mockSave = jest.fn(async (_input: any) => 1)
const mockIssue = jest.fn(async (_input: any, _opts?: any) => ({
  ok: true,
  kind: 'issued',
  tickets: [{ id: 'tk_1' }, { id: 'tk_2' }],
  claims: [{ tierId: 'free', tierName: 'Free', quantity: 2 }],
  promoApplied: false,
}))

jest.mock('stripe', () => jest.fn(() => ({ paymentIntents: { create: mockCreate } })))
jest.mock('@/lib/firebase/admin', () => ({
  adminDb: {
    collection: (name: string) => ({
      doc: (id: string) => ({
        get: async () =>
          name === 'events' && id === mockEvent.id
            ? { id, exists: true, data: () => ({ ...mockEvent }) }
            : { id, exists: false, data: () => undefined },
      }),
    }),
  },
}))
jest.mock('@/lib/registration-questions/server', () => ({
  PENDING_ANSWERS_METADATA_KEY: 'regAnswersId',
  stagePendingAnswers: (input: any) => mockStage(input),
  saveAnswersForTickets: (input: any) => mockSave(input),
}))
jest.mock('@/lib/auth', () => ({ getCurrentUser: jest.fn(async () => ({ id: 'u1', email: 'u@x.com' })) }))
jest.mock('@/lib/security', () => ({
  isBlacklisted: jest.fn(async () => ({ blacklisted: false })),
  shouldRateLimit: jest.fn(async () => ({ limited: false })),
  checkTicketLimit: jest.fn(async () => ({ exceeded: false, currentCount: 0, maxAllowed: 50 })),
  logPurchaseAttempt: jest.fn(async () => undefined),
  detectBotBehavior: jest.fn(async () => false),
  logSuspiciousActivity: jest.fn(async () => undefined),
}))
jest.mock('@/lib/firebase-db/server', () => ({
  createClient: async () => ({
    from: (table: string) => {
      const filters: Array<[string, any]> = []
      const rows = () => {
        const source: any[] = table === 'events' ? [mockEvent] : Object.values(mockTiers)
        return source.filter((r) => filters.every(([f, v]) => String(r[f]) === String(v)))
      }
      const q: any = {
        select: () => q,
        eq: (f: string, v: any) => {
          filters.push([f, v])
          return q
        },
        single: async () => ({ data: rows()[0] ?? null, error: rows()[0] ? null : { message: 'not found' } }),
        then: (resolve: any) => resolve({ data: rows(), error: null }),
      }
      return q
    },
  }),
}))
jest.mock('@/lib/promo-codes', () => ({
  resolvePromoCode: jest.fn(async () => null),
  promoCanCoverOrder: jest.fn(async () => ({ ok: true })),
  promoBuyerKey: jest.fn(() => 'uid:u1'),
}))
jest.mock('@/lib/promoters', () => ({ resolvePromoterCode: jest.fn(async () => null) }))
jest.mock('@/lib/tracking-links', () => ({ resolveOrderAttribution: jest.fn(async () => null) }))
jest.mock('@/lib/payment-provider', () => ({
  ...jest.requireActual('@/lib/payment-provider'),
  getPaymentProviderForEventCountry: jest.fn(() => 'stripe'),
}))
jest.mock('@/lib/admin/platform-settings', () => ({
  getPlatformSettings: jest.fn(async () => require('@/types/platform-settings').DEFAULT_PLATFORM_SETTINGS),
}))
jest.mock('@/lib/firestore/payout-profiles', () => ({ getPayoutProfile: jest.fn(async () => ({ stripeAccountId: 'acct_test' })) }))
jest.mock('@/lib/checkout/destination-readiness', () => ({
  ...jest.requireActual('@/lib/checkout/destination-readiness'),
  checkDestinationReadiness: jest.fn(async () => ({ ok: true })),
}))
jest.mock('@/lib/events/payout-health-notice', () => ({ flagOrganizerCardCheckoutBlocked: jest.fn(async () => undefined) }))
jest.mock('@/lib/events/access-guard', () => ({ hasEventAccess: jest.fn(async () => true) }))
jest.mock('@/lib/guest/checkout', () => ({
  beginGuestCheckout: jest.fn(),
  identityFromUser: (u: any) => ({ isGuest: false, id: u.id, email: u.email, name: '', phone: '' }),
}))
jest.mock('@/lib/guest/identity', () => ({ guestTicketUrl: jest.fn(), validateGuestContact: jest.fn(), normalizePhone: (p: string) => p }))
jest.mock('@/lib/tickets/free-claim-policy', () => ({
  ...jest.requireActual('@/lib/tickets/free-claim-policy'),
  freeClaimAlreadyUsed: jest.fn(async () => false),
}))
jest.mock('@/lib/tickets/free-claim-issue', () => ({ issueFreeClaim: (input: any, opts: any) => mockIssue(input, opts) }))
jest.mock('@/lib/rate-limit', () => ({ consumeRateLimit: jest.fn(async () => ({ limited: false })), clientIp: () => '203.0.113.9' }))
const MOCK_HOLD_ID = `hold_${'a'.repeat(32)}`
jest.mock('@/lib/tickets/seatHolds', () => {
  const actual = jest.requireActual('@/lib/tickets/seatHolds')
  return {
    ...actual,
    createSeatHold: jest.fn(async () => ({ ok: true, reservationId: MOCK_HOLD_ID, holdId: MOCK_HOLD_ID, expiresAt: Date.now() + 480_000 })),
    releaseSeatHold: jest.fn(async () => true),
  }
})

process.env.STRIPE_SECRET_KEY = 'sk_test_dummy'

/* eslint-disable @typescript-eslint/no-var-requires */
const { POST: createIntent } = require('@/app/api/create-payment-intent/route')
const { POST: claimFree } = require('@/app/api/tickets/claim-free/route')
const { createSeatHold } = require('@/lib/tickets/seatHolds')

const QUESTIONS = [
  { id: 'q_ec_name', type: 'short_text', label: 'Emergency contact name', required: true, scope: 'attendee', show_at_door: true },
  { id: 'q_ec_phone', type: 'phone', label: 'Emergency contact phone', required: true, scope: 'attendee', show_at_door: true },
  { id: 'q_exp', type: 'single_choice', label: 'Experience', options: ['None', 'Some'], required: true, scope: 'order' },
  { id: 'q_med', type: 'long_text', label: 'Medical notes', required: false, scope: 'attendee', sensitive: true },
]
const GOOD = {
  order: { q_exp: 'Some' },
  attendees: [
    { q_ec_name: 'Jane', q_ec_phone: '5145550101', q_med: 'Asthma' },
    { q_ec_name: 'John', q_ec_phone: '5145550102' },
  ],
}

async function call(handler: any, url: string, body: Record<string, any>) {
  const res = await handler(new Request(`http://localhost${url}`, { method: 'POST', body: JSON.stringify({ eventId: 'evt1', ...body }) }))
  return { status: res.status, data: await res.json() }
}

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
})

beforeEach(() => {
  mockCreate.mockClear()
  mockStage.mockClear()
  mockSave.mockClear()
  mockIssue.mockClear()
  ;(createSeatHold as jest.Mock).mockClear()
  for (const k of Object.keys(mockTiers)) delete mockTiers[k]
  for (const k of Object.keys(mockEvent)) delete mockEvent[k]
  Object.assign(mockEvent, {
    id: 'evt1',
    title: 'Trail run',
    country: 'CA',
    currency: 'CAD',
    fee_incidence: 'buyer',
    organizer_id: 'org1',
    status: 'published',
    is_published: true,
    start_datetime: new Date(Date.now() + 7 * 864e5).toISOString(),
    ticket_price: 0,
    registration_questions: QUESTIONS,
  })
  mockTiers.ga = { id: 'ga', event_id: 'evt1', name: 'GA', price: 25, total_quantity: 100, sold_quantity: 0 }
  mockTiers.free = { id: 'free', event_id: 'evt1', name: 'Free', price: 0, total_quantity: 100, sold_quantity: 0 }
})

describe('create-payment-intent (paid)', () => {
  it('refuses an order missing a required answer, before any hold or PaymentIntent', async () => {
    const { status, data } = await call(createIntent, '/api/create-payment-intent', {
      tiers: [{ tierId: 'ga', quantity: 2 }],
      registrationAnswers: { order: GOOD.order, attendees: [GOOD.attendees[0]] },
    })
    expect(status).toBe(400)
    expect(data.code).toBe('registration_answers_invalid')
    expect(data.errors).toEqual(expect.arrayContaining([expect.objectContaining({ questionId: 'q_ec_name', attendeeIndex: 1 })]))
    expect(createSeatHold).not.toHaveBeenCalled()
    expect(mockCreate).not.toHaveBeenCalled()
    expect(mockStage).not.toHaveBeenCalled()
  })

  it('refuses an old client that sends no answers at all', async () => {
    const { status, data } = await call(createIntent, '/api/create-payment-intent', { tierId: 'ga', quantity: 1 })
    expect(status).toBe(400)
    expect(data.code).toBe('registration_answers_invalid')
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it('stages valid answers server-side and puts only the staging id on the intent', async () => {
    const { status } = await call(createIntent, '/api/create-payment-intent', {
      tiers: [{ tierId: 'ga', quantity: 2 }],
      registrationAnswers: GOOD,
    })
    expect(status).toBe(200)
    expect(mockStage).toHaveBeenCalledTimes(1)
    const staged = mockStage.mock.calls[0][0]
    expect(staged).toEqual(expect.objectContaining({ eventId: 'evt1', userId: 'u1' }))
    expect(staged.answers.order.map((a: any) => a.value)).toEqual(['Some'])
    expect(staged.answers.attendees.map((list: any[]) => list.map((a) => a.value))).toEqual([
      ['Jane', '5145550101', 'Asthma'],
      ['John', '5145550102'],
    ])
    const md = mockCreate.mock.calls[0][0].metadata
    expect(md.regAnswersId).toBe('stage_1')
    // No answer text ever reaches Stripe.
    expect(JSON.stringify(md)).not.toMatch(/Jane|5145550101|Asthma/)
  })

  it('an event without questions is unchanged', async () => {
    delete mockEvent.registration_questions
    const { status } = await call(createIntent, '/api/create-payment-intent', { tierId: 'ga', quantity: 1 })
    expect(status).toBe(200)
    expect(mockStage).not.toHaveBeenCalled()
    expect(mockCreate.mock.calls[0][0].metadata.regAnswersId).toBeUndefined()
  })
})

describe('claim-free (free / RSVP)', () => {
  it('refuses a claim missing a required answer, before anything is issued', async () => {
    const { status, data } = await call(claimFree, '/api/tickets/claim-free', {
      selections: [{ tierId: 'free', quantity: 2 }],
      registrationAnswers: { order: {}, attendees: GOOD.attendees },
    })
    expect(status).toBe(400)
    expect(data.code).toBe('registration_answers_invalid')
    expect(mockIssue).not.toHaveBeenCalled()
    expect(mockSave).not.toHaveBeenCalled()
  })

  it('writes valid answers on the tickets it issued, in ticket order', async () => {
    const { status } = await call(claimFree, '/api/tickets/claim-free', {
      selections: [{ tierId: 'free', quantity: 2 }],
      registrationAnswers: GOOD,
    })
    expect(status).toBe(200)
    expect(mockIssue).toHaveBeenCalledTimes(1)
    expect(mockSave).toHaveBeenCalledWith(
      expect.objectContaining({ eventId: 'evt1', organizerId: 'org1', userId: 'u1', ticketIds: ['tk_1', 'tk_2'] })
    )
    expect(mockSave.mock.calls[0][0].answers.attendees[1].map((a: any) => a.value)).toEqual(['John', '5145550102'])
  })

  it('an event without questions claims exactly as before', async () => {
    delete mockEvent.registration_questions
    const { status } = await call(claimFree, '/api/tickets/claim-free', { selections: [{ tierId: 'free', quantity: 1 }] })
    expect(status).toBe(200)
    expect(mockSave).not.toHaveBeenCalled()
  })
})
