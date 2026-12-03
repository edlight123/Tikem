/**
 * @jest-environment node
 *
 * The per-type free limits every paid rail and mobile-money fulfillment apply to
 * the FREE lines of an order (lib/tickets/free-claim-policy freeLinesLimitRefusal,
 * lib/tickets/fulfillment freeOrderLinesOverLimit): each free type is held to its
 * own "Max per person" (else 2, or the family size), and the order to 10.
 */
jest.mock('@/lib/firebase/admin', () => ({ adminDb: {} }))
jest.mock('@/lib/firebase-db/server', () => ({ createClient: async () => ({}) }))

import { freeLinesLimitRefusal } from '@/lib/tickets/free-claim-policy'
import { freeOrderLinesOverLimit } from '@/lib/tickets/fulfillment'

const event = {}
const family = { family_registration: true, family_max: 5 }

describe('freeLinesLimitRefusal', () => {
  it('passes a free type within the default of 2', () => {
    expect(freeLinesLimitRefusal([{ listPrice: 0, quantity: 2, tierId: 'a' }], event)).toBeNull()
  })

  it('refuses a free type above the default of 2', () => {
    expect(freeLinesLimitRefusal([{ listPrice: 0, quantity: 3, tierId: 'a', tierName: 'Adults' }], event)).toEqual({
      status: 400,
      code: 'free_limit_exceeded',
      error: 'Limit of 2 tickets per person for Adults.',
    })
  })

  it("uses the organizer's Max per person when set", () => {
    expect(freeLinesLimitRefusal([{ listPrice: 0, quantity: 5, tierId: 'a', maxPerPerson: 5 }], event)).toBeNull()
    expect(freeLinesLimitRefusal([{ listPrice: 0, quantity: 2, tierId: 'a', maxPerPerson: 1 }], event)?.error).toBe(
      'Limit of 1 ticket per person for this ticket.'
    )
  })

  it('counts each type on its own, and splits of one type together', () => {
    expect(
      freeLinesLimitRefusal(
        [
          { listPrice: 0, quantity: 2, tierId: 'a' },
          { listPrice: 0, quantity: 2, tierId: 'b' },
        ],
        event
      )
    ).toBeNull()
    expect(
      freeLinesLimitRefusal(
        [
          { listPrice: 0, quantity: 2, tierId: 'a' },
          { listPrice: 0, quantity: 1, tierId: 'a' },
        ],
        event
      )
    ).not.toBeNull()
  })

  it('treats tier-less (legacy) free lines as one type', () => {
    expect(freeLinesLimitRefusal([{ listPrice: 0, quantity: 3, tierId: null }], event)).not.toBeNull()
  })

  it('ignores paid lines', () => {
    expect(freeLinesLimitRefusal([{ listPrice: 1000, quantity: 9, tierId: 'ga' }], event)).toBeNull()
  })

  it('holds the whole order to the 10-ticket ceiling', () => {
    const lines = ['a', 'b', 'c', 'd', 'e', 'f'].map((tierId) => ({ listPrice: 0, quantity: 2, tierId }))
    expect(freeLinesLimitRefusal(lines, event)?.error).toBe('You can add at most 10 free tickets to an order.')
  })

  it('a family event lifts the default to the family size', () => {
    expect(freeLinesLimitRefusal([{ listPrice: 0, quantity: 5, tierId: 'a' }], family)).toBeNull()
    expect(freeLinesLimitRefusal([{ listPrice: 0, quantity: 6, tierId: 'a' }], family)).not.toBeNull()
  })
})

describe('freeOrderLinesOverLimit (fulfillment re-check)', () => {
  const order = { promo_code_id: null }

  it('flags a stored order whose free type exceeds its limit', () => {
    expect(
      freeOrderLinesOverLimit(
        [
          { tierId: 'free', quantity: 3, unitPrice: 0, listUnitPrice: 0 },
          { tierId: 'ga', quantity: 1, unitPrice: 1000, listUnitPrice: 1000 },
        ],
        order,
        event
      )
    ).toBe(true)
  })

  it('passes a stored order within the stamped Max per person', () => {
    expect(
      freeOrderLinesOverLimit([{ tierId: 'free', quantity: 4, unitPrice: 0, listUnitPrice: 0, maxPerPerson: 4 }], order, event)
    ).toBe(false)
  })

  it('a promo-zeroed paid line is not a free line', () => {
    expect(
      freeOrderLinesOverLimit([{ tierId: 'ga', quantity: 5, unitPrice: 0, listUnitPrice: 1000 }], { promo_code_id: 'p' }, event)
    ).toBe(false)
  })
})
