/**
 * Event-wide capacity (events.capacity_total) on the REAL sharded inventory,
 * against a Firestore fake with optimistic-concurrency transactions: tiers of
 * 50 men / 50 women / 50 kids under a cap of 100 sell out at 100 whatever the
 * mix, holds count, parallel checkouts at the cap never oversell, and a
 * released seat sells again.
 *
 * @jest-environment node
 */
import { createConcurrentFirestore } from './helpers/concurrentFirestore'

const mockFs = createConcurrentFirestore({ maxAttempts: 5 })
jest.mock('@/lib/firebase/admin', () => ({
  get adminDb() {
    return mockFs.db
  },
}))

process.env.INVENTORY_RETRY_BASE_MS = '1'

/* eslint-disable @typescript-eslint/no-var-requires */
const shards = require('@/lib/tickets/inventoryShards')
const holds = require('@/lib/tickets/seatHolds')
const inventory = require('@/lib/tickets/inventory')

const EVT = 'evt_cap'

function seed(capTotal: number | null, tierQty = 50) {
  mockFs.seed(`events/${EVT}`, {
    title: 'Gala',
    capacity: tierQty * 3,
    total_tickets: tierQty * 3,
    ...(capTotal === null ? {} : { capacity_total: capTotal }),
    tickets_sold: 0,
  })
  for (const id of ['men', 'women', 'kids']) {
    mockFs.seed(`ticket_tiers/${id}`, { event_id: EVT, total_quantity: tierQty, sold_quantity: 0 })
  }
}
const used = async () => (await shards.availabilityOf(EVT, shards.EVENT_BUCKET)).used

beforeEach(() => {
  mockFs.reset()
  jest.spyOn(console, 'error').mockImplementation(() => undefined)
  jest.spyOn(console, 'warn').mockImplementation(() => undefined)
})
afterEach(() => jest.restoreAllMocks())

describe('capacity_total across ticket types', () => {
  it('the event bucket is capped at capacity_total, not the tier sum', async () => {
    seed(100)
    expect(shards.eventCapacityOf(mockFs.get(`events/${EVT}`))).toBe(100)
  })

  it('sells out at the cap whatever the mix (holds count)', async () => {
    seed(100)
    const a = await holds.createSeatHold({ eventId: EVT, quantity: 50, tierIncrements: [{ tierId: 'men', quantity: 50 }], source: 'card' })
    const b = await holds.createSeatHold({ eventId: EVT, quantity: 45, tierIncrements: [{ tierId: 'women', quantity: 45 }], source: 'card' })
    expect(a.ok && b.ok).toBe(true)
    // 5 left event-wide even though "kids" has 50 of its own.
    const c = await holds.createSeatHold({ eventId: EVT, quantity: 6, tierIncrements: [{ tierId: 'kids', quantity: 6 }], source: 'card' })
    expect(c).toEqual(expect.objectContaining({ ok: false, reason: 'event_capacity', remaining: 5 }))
    const d = await holds.createSeatHold({ eventId: EVT, quantity: 5, tierIncrements: [{ tierId: 'kids', quantity: 5 }], source: 'card' })
    expect(d.ok).toBe(true)
    const e = await holds.createSeatHold({ eventId: EVT, quantity: 1, tierIncrements: [{ tierId: 'women', quantity: 1 }], source: 'card' })
    expect(e).toEqual(expect.objectContaining({ ok: false, reason: 'event_capacity' }))
    expect(await used()).toBe(100)
  })

  it('a tier still sells out on its own quantity under the cap', async () => {
    seed(100)
    const a = await holds.createSeatHold({ eventId: EVT, quantity: 30, tierIncrements: [{ tierId: 'men', quantity: 30 }], source: 'card', ownerKey: 'a' })
    expect(a.ok).toBe(true)
    const b = await holds.createSeatHold({ eventId: EVT, quantity: 21, tierIncrements: [{ tierId: 'men', quantity: 21 }], source: 'card', ownerKey: 'b' })
    expect(b).toEqual(expect.objectContaining({ ok: false, reason: 'tier_capacity', tierId: 'men' }))
  })

  it('parallel checkouts at the cap never oversell', async () => {
    seed(100)
    // 30 buyers of 4 tickets each across the three tiers: 120 asked, 100 exist.
    const tiers = ['men', 'women', 'kids']
    const out = await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        holds
          .createSeatHold({
            eventId: EVT,
            quantity: 4,
            tierIncrements: [{ tierId: tiers[i % 3], quantity: 4 }],
            source: 'card',
            ownerKey: `buyer_${i}`,
          })
          .catch((e: any) => ({ ok: false, reason: 'threw', e }))
      )
    )
    const won = out.filter((r: any) => r.ok).length
    expect(won * 4).toBeLessThanOrEqual(100)
    expect(await used()).toBe(won * 4)
    expect(await used()).toBeLessThanOrEqual(100)
    // Contention may refuse a few as 'busy' (retryable), never more than the cap sells.
    for (const r of out as any[]) {
      if (!r.ok) expect(['event_capacity', 'tier_capacity', 'busy']).toContain(r.reason)
    }
  })

  it('free claims (sold directly) respect the cap too', async () => {
    seed(3)
    const r1 = await inventory.reserveInventoryAtomic({ eventId: EVT, quantity: 2, tierIncrements: [{ tierId: 'men', quantity: 2 }] })
    const r2 = await inventory.reserveInventoryAtomic({ eventId: EVT, quantity: 2, tierIncrements: [{ tierId: 'kids', quantity: 2 }] })
    expect(r1.ok).toBe(true)
    expect(r2).toEqual(expect.objectContaining({ ok: false, reason: 'event_capacity', remaining: 1 }))
  })

  it('a released seat (a cancellation) sells again', async () => {
    seed(2)
    const r1 = await inventory.reserveInventoryAtomic({ eventId: EVT, quantity: 2, tierIncrements: [{ tierId: 'men', quantity: 2 }] })
    expect(r1.ok).toBe(true)
    expect((await holds.createSeatHold({ eventId: EVT, quantity: 1, tierIncrements: [], source: 'card' })).ok).toBe(false)
    await shards.releaseSeats({ reservationId: r1.reservationId, quantity: 1, tierIncrements: [{ tierId: 'men', quantity: 1 }] })
    const again = await holds.createSeatHold({ eventId: EVT, quantity: 1, tierIncrements: [{ tierId: 'women', quantity: 1 }], source: 'card' })
    expect(again.ok).toBe(true)
  })

  it('raising the cap later opens more seats (shards re-level on a capacity change)', async () => {
    seed(2)
    expect((await inventory.reserveInventoryAtomic({ eventId: EVT, quantity: 2, tierIncrements: [] })).ok).toBe(true)
    expect((await inventory.reserveInventoryAtomic({ eventId: EVT, quantity: 1, tierIncrements: [] })).ok).toBe(false)
    mockFs.seed(`events/${EVT}`, { ...mockFs.get(`events/${EVT}`), capacity_total: 4 })
    expect((await inventory.reserveInventoryAtomic({ eventId: EVT, quantity: 2, tierIncrements: [] })).ok).toBe(true)
    expect((await inventory.reserveInventoryAtomic({ eventId: EVT, quantity: 1, tierIncrements: [] })).ok).toBe(false)
  })

  it('without capacity_total the tier sum is the cap, as before', async () => {
    seed(null, 2)
    expect(shards.eventCapacityOf(mockFs.get(`events/${EVT}`))).toBe(6)
  })
})
