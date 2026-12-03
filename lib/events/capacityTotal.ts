/**
 * Event-wide capacity: the most tickets the WHOLE event may sell, whatever the
 * mix of ticket types (`events.capacity_total`). An event with 50 men, 50 women
 * and 50 kids tickets and a capacity of 100 is sold out at 100, however those
 * 100 split. Pure; mobile/lib/capacityTotal.ts is a byte-for-byte mirror
 * (__tests__/refund-policy-parity.test.ts).
 *
 * The sale gate is the `_event` bucket of the sharded inventory
 * (lib/tickets/inventoryShards.ts eventCapacityOf), which already counts live
 * checkout holds, so the cap is enforced atomically with no new mechanism:
 * this module only decides the number that bucket is capped at.
 *
 * Absent, null or 0 = no event-wide cap (the tiers' own quantities still apply).
 */

export const MAX_CAPACITY_TOTAL = 1_000_000

/** The organizer's event-wide cap, or null when none is set. */
export function capacityTotalOf(event: Record<string, any> | null | undefined): number | null {
  const n = Number(event?.capacity_total)
  return Number.isInteger(n) && n > 0 && n <= MAX_CAPACITY_TOTAL ? n : null
}

/**
 * The capacity the event's sale gate uses: the stored ticket capacity
 * (max_tickets ?? capacity ?? total_tickets, the sum of the tiers) capped by
 * the organizer's event-wide total. null = unlimited.
 */
export function effectiveEventCapacity(event: Record<string, any> | null | undefined): number | null {
  if (!event) return null
  const raw = Number(event.max_tickets ?? event.capacity ?? event.total_tickets ?? 0)
  const legacy = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : null
  const total = capacityTotalOf(event)
  if (total === null) return legacy
  return legacy === null ? total : Math.min(legacy, total)
}

export type CapacityTotalError = 'not_whole' | 'too_big' | 'below_sold'

/**
 * Validate what the organizer typed. '' / null / 0 clears the cap. A cap below
 * what is already sold is refused (the inventory would honour the seats already
 * sold anyway; refusing keeps the organizer from believing they shrank it).
 */
export function validateCapacityTotal(
  raw: unknown,
  ticketsSold: number
): { ok: true; value: number | null } | { ok: false; error: CapacityTotalError; min?: number } {
  const s = typeof raw === 'number' ? String(raw) : String(raw ?? '').trim()
  if (s === '' || s === '0') return { ok: true, value: null }
  if (!/^\d+$/.test(s)) return { ok: false, error: 'not_whole' }
  const n = Number(s)
  if (n > MAX_CAPACITY_TOTAL) return { ok: false, error: 'too_big' }
  const sold = Math.max(0, Math.floor(Number(ticketsSold) || 0))
  if (n < sold) return { ok: false, error: 'below_sold', min: sold }
  return { ok: true, value: n }
}

/**
 * The "of N" the pages print (sold out at N): the stored ticket total capped
 * by the event-wide cap. 0 = unlimited, the readers' existing convention.
 */
export function displayTotalTickets(event: Record<string, any> | null | undefined): number {
  const raw = Number(event?.total_tickets || event?.capacity || 0)
  const base = Number.isFinite(raw) && raw > 0 ? Math.floor(raw) : 0
  const cap = capacityTotalOf(event)
  if (cap === null) return base
  return base > 0 ? Math.min(base, cap) : cap
}
