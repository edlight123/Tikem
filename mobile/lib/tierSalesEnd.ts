/**
 * When a ticket tier stops selling (owner decision, 2026-11-27, matching the
 * add-ons): its own `sales_end` when the organizer set one, else the moment
 * the EVENT ENDS. An event with no stored end is taken to sell until
 * NO_END_SALES_GRACE_MS after it starts (lib/tickets/purchasable's
 * NO_END_TIME_SALES_GRACE_MS, the event-level gate every checkout runs).
 *
 * "If I don't set a sale period, will sales automatically end at the start
 * time of the event?" (Stephanie): no, they close when the event ends.
 *
 * One rule for the paid checkout, the free claim and both ticket pickers.
 * The app cannot import from here (separate bundle), so
 * mobile/lib/tierSalesEnd.ts is a byte-identical copy;
 * __tests__/tier-sales-end.test.ts fails if they drift.
 */

/** How long after its START an event with no end keeps selling (24 hours). */
export const NO_END_SALES_GRACE_MS = 24 * 60 * 60 * 1000

type When = string | number | Date | { toDate: () => Date } | { seconds: number } | null | undefined

function toDate(v: unknown): Date | null {
  if (v === null || v === undefined || v === '') return null
  let d: Date | null = null
  if (v instanceof Date) d = v
  else if (typeof v === 'string' || typeof v === 'number') d = new Date(v)
  else if (typeof (v as { toDate?: unknown }).toDate === 'function') d = (v as { toDate: () => Date }).toDate()
  else if (typeof (v as { seconds?: unknown }).seconds === 'number') d = new Date((v as { seconds: number }).seconds * 1000)
  return d && Number.isFinite(d.getTime()) ? d : null
}

/** When this tier stops selling, or null when neither it nor its event says. */
export function tierSalesEnd(
  tier: { sales_end?: When } | null | undefined,
  event: { start?: When; end?: When } | null | undefined
): Date | null {
  const own = toDate(tier?.sales_end)
  if (own) return own
  const end = toDate(event?.end)
  if (end) return end
  const start = toDate(event?.start)
  return start ? new Date(start.getTime() + NO_END_SALES_GRACE_MS) : null
}

/** Has this tier's sale closed (its own end, else the event's end)? */
export function tierSalesEnded(
  tier: { sales_end?: When } | null | undefined,
  event: { start?: When; end?: When } | null | undefined,
  now: Date = new Date()
): boolean {
  const end = tierSalesEnd(tier, event)
  return !!end && end.getTime() < now.getTime()
}
