/**
 * Settlement merchant (on_behalf_of) for US and French organizers, ported from
 * Tikra 6b9f7552 and extended to France (owner decision 2026-12-04).
 *
 * US and FR organizers are the merchant of record for their card sales: the
 * destination charge carries on_behalf_of = their account. The transfer and the
 * application fee are unchanged, so the organizer's net and Tikèm's take are
 * the same numbers. Canada keeps plain destination charges; Haiti card sales
 * stay on Tikèm's own Stripe account with no destination at all.
 *
 * Route harness copied from haiti-card-checkout.test.ts.
 *
 * @jest-environment node
 */

const mockTiers: Record<string, any> = {}
const mockEvent: Record<string, any> = {}
const mockPromo = { doc: null as any }
const mockCreate = jest.fn(async (args: any) => ({ id: 'pi_test', client_secret: 'pi_test_secret', ...args }))

const mockAccounts: Record<string, any> = {}
const mockRetrieve = jest.fn(async (id: string) => {
  if (mockAccounts[id] === 'unreachable') throw Object.assign(new Error('socket hang up'), { type: 'StripeConnectionError' })
  if (!mockAccounts[id]) throw Object.assign(new Error('No such account'), { type: 'StripeInvalidRequestError', code: 'account_invalid' })
  return mockAccounts[id]
})
jest.mock('stripe', () => jest.fn(() => ({ paymentIntents: { create: mockCreate }, accounts: { retrieve: mockRetrieve } })))
jest.mock('@/lib/firebase/admin', () => ({ adminDb: {} }))
// Never a live rate lookup from a test: the guarded engine is scripted.
const mockFx = { result: null as any, error: null as any }
const mockGetRate = jest.fn(async (_opts?: any) => {
  if (mockFx.error) throw mockFx.error
  return mockFx.result
})
jest.mock('@/lib/fx/usd-htg', () => ({
  ...jest.requireActual('@/lib/fx/usd-htg'),
  getUsdToHtgBaseRate: (opts?: any) => mockGetRate(opts),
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
  resolvePromoCode: jest.fn(async () => mockPromo.doc),
  promoCanCoverOrder: jest.fn(async () => ({ ok: true })),
  promoBuyerKey: jest.fn(() => 'uid:u1'),
}))
jest.mock('@/lib/promoters', () => ({ resolvePromoterCode: jest.fn(async () => null) }))
jest.mock('@/lib/tracking-links', () => ({ resolveOrderAttribution: jest.fn(async () => null) }))
// The REAL rail decision (HT -> stripe_platform); only the kill switch is scripted.
const mockHaitiCard = { enabled: true }
jest.mock('@/lib/payment-provider', () => ({
  ...jest.requireActual('@/lib/payment-provider'),
  haitiCardEnabled: jest.fn(() => mockHaitiCard.enabled),
}))
jest.mock('@/lib/admin/platform-settings', () => ({
  getPlatformSettings: jest.fn(async () => require('@/types/platform-settings').DEFAULT_PLATFORM_SETTINGS),
}))
const mockProfile = { value: null as any }
jest.mock('@/lib/firestore/payout-profiles', () => ({
  getPayoutProfile: jest.fn(async () => mockProfile.value),
  getPayoutProfileRef: jest.fn(),
}))
jest.mock('@/lib/events/payout-health-notice', () => ({ flagOrganizerCardCheckoutBlocked: jest.fn(async () => undefined) }))
jest.mock('@/lib/events/access-guard', () => ({ hasEventAccess: jest.fn(async () => true) }))
jest.mock('@/lib/guest/checkout', () => ({
  beginGuestCheckout: jest.fn(),
  identityFromUser: (u: any) => ({ isGuest: false, id: u.id, email: u.email, name: '', phone: '' }),
}))
jest.mock('@/lib/guest/identity', () => ({ guestTicketUrl: jest.fn(), validateGuestContact: jest.fn() }))
const mockFreeClaim = { used: false }
jest.mock('@/lib/tickets/free-claim-policy', () => ({
  ...jest.requireActual('@/lib/tickets/free-claim-policy'),
  freeClaimAlreadyUsed: jest.fn(async () => mockFreeClaim.used),
}))

// Seat holds (lib/tickets/seatHolds.ts) are exercised against a real-transaction fake in
// seat-holds-inventory.test.ts; here the hold's verdict is scripted.
const MOCK_HOLD_ID = `hold_${'a'.repeat(32)}`
const mockHold = { outcome: null as any }
jest.mock('@/lib/tickets/seatHolds', () => {
  const actual = jest.requireActual('@/lib/tickets/seatHolds')
  return {
    ...actual,
    createSeatHold: jest.fn(async () =>
      mockHold.outcome || { ok: true, reservationId: MOCK_HOLD_ID, holdId: MOCK_HOLD_ID, expiresAt: Date.now() + 480_000 }
    ),
    releaseSeatHold: jest.fn(async () => true),
  }
})

process.env.STRIPE_SECRET_KEY = 'sk_test_dummy'

const { POST } = require('@/app/api/create-payment-intent/route')
const { decodeCardOrderLines } = require('@/lib/checkout/card-order-lines')

function tier(id: string, price: number, extra: Record<string, any> = {}) {
  mockTiers[id] = { id, event_id: 'evt1', name: id.toUpperCase(), price, total_quantity: 100, sold_quantity: 0, ...extra }
}

async function post(body: Record<string, any>) {
  const res = await POST(new Request('http://localhost/api/create-payment-intent', { method: 'POST', body: JSON.stringify({ eventId: 'evt1', ...body }) }))
  return { status: res.status, data: await res.json() }
}

const lastIntent = () => mockCreate.mock.calls[mockCreate.mock.calls.length - 1][0]

beforeAll(() => {
  jest.spyOn(console, 'log').mockImplementation(() => undefined)
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
})

beforeEach(() => {
  mockCreate.mockClear()
  for (const k of Object.keys(mockTiers)) delete mockTiers[k]
  for (const k of Object.keys(mockEvent)) delete mockEvent[k]
  Object.assign(mockEvent, {
    id: 'evt1',
    title: 'Show',
    country: 'US',
    currency: 'USD',
    fee_incidence: null,
    organizer_id: 'org1',
    status: 'published',
    is_published: true,
    start_datetime: new Date(Date.now() + 7 * 864e5).toISOString(),
    ticket_price: 50,
  })
  mockPromo.doc = null
  mockFreeClaim.used = false
  mockHold.outcome = null
  mockHaitiCard.enabled = true
  mockFx.error = null
  mockFx.result = { baseRate: 131.58, provider: 'https://open.er-api.com/v6/latest/USD', fetchedAtIso: '2026-11-24T00:00:00Z', source: 'live' }
  mockGetRate.mockClear()
  delete process.env.HAITI_CARD_MIN_USD
  tier('vip', 50)
  mockRetrieve.mockClear()
  for (const k of Object.keys(mockAccounts)) delete mockAccounts[k]
  mockProfile.value = null
  require('@/lib/checkout/destination-readiness').clearDestinationReadinessCache()
})


import {
  merchantCountryForSale,
  needsSettlementMerchant,
  requestsTransfersCapability,
  SETTLEMENT_MERCHANT_STATEMENT_DESCRIPTOR,
  SETTLEMENT_MERCHANT_STATEMENT_DESCRIPTOR_PREFIX,
} from '@/lib/checkout/settlement-merchant'
import { expressAccountParams } from '@/lib/stripe-connect-account'
import { accountCanReceiveDestinationCharges, checkDestinationReadiness, clearDestinationReadinessCache } from '@/lib/checkout/destination-readiness'

describe('which organizers sell as merchant of record', () => {
  it('US and FR take on_behalf_of; Canada, Haiti and anything else do not', () => {
    expect(needsSettlementMerchant('US')).toBe(true)
    expect(needsSettlementMerchant('us')).toBe(true)
    expect(needsSettlementMerchant('FR')).toBe(true)
    expect(needsSettlementMerchant(' fr ')).toBe(true)
    expect(needsSettlementMerchant('CA')).toBe(false)
    expect(needsSettlementMerchant('HT')).toBe(false)
    expect(needsSettlementMerchant('')).toBe(false)
    expect(needsSettlementMerchant(null)).toBe(false)
  })

  it('only the US goes without transfers', () => {
    expect(requestsTransfersCapability('US')).toBe(false)
    expect(requestsTransfersCapability('FR')).toBe(true)
    expect(requestsTransfersCapability('CA')).toBe(true)
  })
})

describe('Express account creation', () => {
  it('US asks for payments only, FR and CA keep payments + transfers', () => {
    const us: any = expressAccountParams({ organizerId: 'o1', country: 'US' })
    expect(us.capabilities).toEqual({ card_payments: { requested: true } })
    const fr: any = expressAccountParams({ organizerId: 'o1', country: 'FR' })
    expect(fr.capabilities).toEqual({ card_payments: { requested: true }, transfers: { requested: true } })
    const ca: any = expressAccountParams({ organizerId: 'o1', country: 'CA' })
    expect(ca.capabilities).toEqual({ card_payments: { requested: true }, transfers: { requested: true } })
  })

  it("US and FR accounts carry Tikèm's statement descriptor; Canada's sales use the platform's", () => {
    for (const country of ['US', 'FR'] as const) {
      const p: any = expressAccountParams({ organizerId: 'o1', country })
      expect(p.settings.payments).toEqual({ statement_descriptor: 'TIKEM' })
      expect(p.settings.card_payments).toEqual({ statement_descriptor_prefix: 'TIKEM' })
      // The manual payout schedule is untouched.
      expect(p.settings.payouts).toEqual({ schedule: { interval: 'manual' } })
    }
    const ca: any = expressAccountParams({ organizerId: 'o1', country: 'CA' })
    expect(ca.settings.payments).toBeUndefined()
    expect(ca.settings.card_payments).toBeUndefined()
    expect(ca.settings.payouts).toEqual({ schedule: { interval: 'manual' } })
  })

  it("the descriptor is within Stripe's rules", () => {
    const full = SETTLEMENT_MERCHANT_STATEMENT_DESCRIPTOR
    const prefix = SETTLEMENT_MERCHANT_STATEMENT_DESCRIPTOR_PREFIX
    expect(full.length).toBeGreaterThanOrEqual(5)
    expect(full.length).toBeLessThanOrEqual(22)
    expect(prefix.length).toBeGreaterThanOrEqual(2)
    expect(prefix.length).toBeLessThanOrEqual(10)
    for (const s of [full, prefix]) {
      expect(s).toMatch(/^[\x20-\x7E]+$/)
      expect(s).not.toMatch(/[<>\\'"*]/)
      expect(s).toMatch(/[A-Za-z]/)
    }
  })
})

describe('destination readiness', () => {
  beforeEach(() => clearDestinationReadinessCache())

  it('a US account is ready on active card payments, with no transfers capability', () => {
    expect(accountCanReceiveDestinationCharges({ country: 'US', charges_enabled: true, capabilities: { card_payments: 'active' } })).toBe(true)
    expect(accountCanReceiveDestinationCharges({ country: 'US', capabilities: { card_payments: 'active' } })).toBe(true)
    expect(accountCanReceiveDestinationCharges({ country: 'US', capabilities: { card_payments: 'pending' } })).toBe(false)
  })

  it('a French account is ready on active card payments with charges on, whatever transfers says', () => {
    expect(accountCanReceiveDestinationCharges({ country: 'FR', charges_enabled: true, capabilities: { card_payments: 'active', transfers: 'active' } })).toBe(true)
    expect(accountCanReceiveDestinationCharges({ country: 'FR', charges_enabled: true, capabilities: { card_payments: 'active', transfers: 'pending' } })).toBe(true)
    expect(accountCanReceiveDestinationCharges({ country: 'FR', charges_enabled: true, capabilities: { card_payments: 'inactive', transfers: 'active' } })).toBe(false)
    expect(accountCanReceiveDestinationCharges({ country: 'FR', charges_enabled: false, capabilities: { card_payments: 'active' } })).toBe(false)
    // No capability reported: only an explicit charges_enabled passes.
    expect(accountCanReceiveDestinationCharges({ country: 'FR', charges_enabled: true })).toBe(true)
    expect(accountCanReceiveDestinationCharges({ country: 'FR' })).toBe(false)
  })

  it('Canada still needs transfers', () => {
    expect(accountCanReceiveDestinationCharges({ country: 'CA', capabilities: { card_payments: 'active', transfers: 'inactive' } })).toBe(false)
    expect(accountCanReceiveDestinationCharges({ country: 'CA', capabilities: { transfers: 'active' } })).toBe(true)
  })

  it('the verdict tells checkout to charge on behalf of US and FR accounts only', async () => {
    const reader = (account: any) => ({ accounts: { retrieve: async () => account } })
    expect(await checkDestinationReadiness('acct_us', { stripe: reader({ id: 'acct_us', country: 'US', capabilities: { card_payments: 'active' } }) }))
      .toEqual({ ok: true, onBehalfOf: true, country: 'US' })
    expect(await checkDestinationReadiness('acct_fr', { stripe: reader({ id: 'acct_fr', country: 'FR', charges_enabled: true, capabilities: { card_payments: 'active', transfers: 'active' } }) }))
      .toEqual({ ok: true, onBehalfOf: true, country: 'FR' })
    expect(await checkDestinationReadiness('acct_ca', { stripe: reader({ id: 'acct_ca', country: 'CA', capabilities: { transfers: 'active' } }) }))
      .toEqual({ ok: true })
  })

  it('wallets declare the merchant of record: the organizer on an on_behalf_of sale, else the platform', () => {
    expect(merchantCountryForSale(true, 'US')).toBe('US')
    expect(merchantCountryForSale(true, 'fr')).toBe('FR')
    expect(merchantCountryForSale(false, 'US')).toBe('CA')
    expect(merchantCountryForSale(false, 'HT')).toBe('CA')
    // No usable country: fall back to the platform rather than send junk to Apple Pay.
    expect(merchantCountryForSale(true, '')).toBe('CA')
    expect(merchantCountryForSale(true, null)).toBe('CA')
  })
})

describe('create-payment-intent: on_behalf_of on the destination charge', () => {
  function organizer(country: 'US' | 'FR' | 'CA', account: any, accountLocation?: string) {
    mockAccounts.acct_org = account === 'unreachable' ? 'unreachable' : { id: 'acct_org', country, charges_enabled: true, ...account }
    mockProfile.value = { stripeAccountId: 'acct_org', accountLocation: accountLocation ?? { US: 'united_states', FR: 'france', CA: 'canada' }[country] }
  }

  it('a US organizer: on_behalf_of = their account, same transfer and application fee', async () => {
    organizer('US', { capabilities: { card_payments: 'active' } })
    const { status, data } = await post({ tierId: 'vip', quantity: 1 })
    expect(status).toBe(200)
    expect(data.merchantCountry).toBe('US')
    const pi = lastIntent()
    expect(pi.currency).toBe('usd')
    expect(pi.on_behalf_of).toBe('acct_org')
    expect(pi.transfer_data).toEqual({ destination: 'acct_org' })
    // The application fee is exactly charge - organizer net, as before.
    expect(pi.application_fee_amount).toBe(pi.amount - Number(pi.metadata.organizerNetCents))
    expect(pi.metadata.onBehalfOf).toBe('true')
    expect(pi.metadata.payoutProvider).toBe('stripe_connect')
  })

  it('a French organizer selling in EUR: on_behalf_of too', async () => {
    Object.assign(mockEvent, { country: 'FR', currency: 'EUR' })
    organizer('FR', { capabilities: { card_payments: 'active', transfers: 'active' } })
    const { status, data } = await post({ tierId: 'vip', quantity: 1 })
    expect(status).toBe(200)
    expect(data.merchantCountry).toBe('FR')
    const pi = lastIntent()
    expect(pi.currency).toBe('eur')
    expect(pi.on_behalf_of).toBe('acct_org')
    expect(pi.transfer_data).toEqual({ destination: 'acct_org' })
    expect(pi.application_fee_amount).toBe(pi.amount - Number(pi.metadata.organizerNetCents))
  })

  it('a Canadian organizer: plain destination charge, no on_behalf_of', async () => {
    Object.assign(mockEvent, { country: 'CA', currency: 'CAD' })
    organizer('CA', { capabilities: { card_payments: 'active', transfers: 'active' } })
    const { status, data } = await post({ tierId: 'vip', quantity: 1 })
    expect(status).toBe(200)
    expect(data.merchantCountry).toBe('CA')
    const pi = lastIntent()
    expect(pi.on_behalf_of).toBeUndefined()
    expect(pi.transfer_data).toEqual({ destination: 'acct_org' })
    expect(pi.metadata.onBehalfOf).toBeUndefined()
  })

  it("the Stripe account's own country decides, not the event's", async () => {
    // A Canadian organizer's account selling a US event: no on_behalf_of.
    organizer('CA', { capabilities: { card_payments: 'active', transfers: 'active' } })
    await post({ tierId: 'vip', quantity: 1 })
    expect(lastIntent().on_behalf_of).toBeUndefined()
  })

  it('a US account whose card payments are not active is refused before anything is created', async () => {
    organizer('US', { capabilities: { card_payments: 'pending' } })
    const { status, data } = await post({ tierId: 'vip', quantity: 1 })
    expect(status).toBe(409)
    expect(data.code).toBe('organizer_payments_unavailable')
    expect(mockCreate).not.toHaveBeenCalled()
  })

  it("when Stripe can't be asked, the payout profile's country decides", async () => {
    organizer('US', 'unreachable', 'united_states')
    const us = await post({ tierId: 'vip', quantity: 1 })
    expect(lastIntent().on_behalf_of).toBe('acct_org')
    expect(us.data.merchantCountry).toBe('US')

    clearDestinationReadinessCache()
    Object.assign(mockEvent, { country: 'CA', currency: 'CAD' })
    organizer('CA', 'unreachable', 'canada')
    await post({ tierId: 'vip', quantity: 1 })
    expect(lastIntent().on_behalf_of).toBeUndefined()
  })

  it('a Haiti card sale is untouched: platform charge, no destination, no on_behalf_of', async () => {
    Object.assign(mockEvent, { country: 'HT', currency: 'USD' })
    organizer('US', { capabilities: { card_payments: 'active' } })
    const { status, data } = await post({ tierId: 'vip', quantity: 1 })
    expect(status).toBe(200)
    // Tikèm's own (Canadian) account is the merchant of record.
    expect(data.merchantCountry).toBe('CA')
    const pi = lastIntent()
    expect(pi.transfer_data).toBeUndefined()
    expect(pi.application_fee_amount).toBeUndefined()
    expect(pi.on_behalf_of).toBeUndefined()
    expect(pi.metadata.payoutProvider).toBe('stripe_platform')
    expect(mockRetrieve).not.toHaveBeenCalled()
  })
})
