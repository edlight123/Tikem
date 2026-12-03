/**
 * One place decides "is this free or paid" and "what does this order cost".
 *
 * Why this exists: an event may offer a FREE tier and a PAID tier side by side
 * (e.g. "Free RSVP — 0 HTG" next to "General Admission — 1,500 HTG"). The old
 * test for freeness was `event.ticket_price === 0`, and `ticket_price` is
 * persisted as the LOWEST tier price — so a single free tier flipped the whole
 * event to "free" and the buyer was routed straight to the free-claim modal,
 * never shown the paid tier at all. Freeness is therefore a property of the
 * TIER SET, not of one denormalized number.
 *
 * MONEY CONVENTION (matches the rest of the app): amounts are stored and passed
 * around in MAJOR units (1500 = 1,500 HTG), NOT cents. Only `lib/earnings.ts`
 * works in cents, and it converts at its own boundary. To keep totals free of
 * floating-point drift, every multiply/discount here happens on integer cents
 * internally and converts back to major units exactly once at the end.
 */

/** A tier as seen by any reader — collection doc, embedded array entry, or form row. */
export interface TierPriceLike {
  price?: number | string | null;
}

/** The subset of an event doc needed to classify its pricing. */
export interface EventPricingLike {
  /** Free-RSVP event: one free tier sized by an attendance cap. */
  is_rsvp?: boolean;
  /**
   * Explicit "at least one tier costs money" flag, stamped at save time. This is
   * the authoritative signal; the fallbacks below only cover legacy docs written
   * before it shipped.
   */
  has_paid_tiers?: boolean;
  /** Lowest tier price, denormalized for "from" display. NOT a freeness test. */
  ticket_price?: number | null;
  /** Embedded copy of the tier set (mobile-written events carry this). */
  ticket_tiers?: TierPriceLike[] | null;
}

export type EventPricingKind =
  /** Every way in is free. */
  | 'free'
  /** Every way in costs money. */
  | 'paid'
  /** Free AND paid tiers coexist — the buyer must choose. */
  | 'mixed';

export interface EventPricing {
  kind: EventPricingKind;
  /** True when NO tier costs money — the only kind that may skip tier selection. */
  isFreeOnly: boolean;
  /** True when at least one tier costs money (kind is 'paid' or 'mixed'). */
  hasPaidTier: boolean;
  /** True when at least one tier is free (kind is 'free' or 'mixed'). */
  hasFreeTier: boolean;
  /**
   * Cheapest PAID tier price, or null when unknown (legacy docs with no embedded
   * tier set) or when nothing is paid. Callers must render no price rather than
   * guess when this is null.
   */
  lowestPaidPrice: number | null;
}

/** Coerce any tier price representation to a finite non-negative number. */
export function tierPrice(tier: TierPriceLike | null | undefined): number {
  const n = Number(tier?.price ?? 0);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Mirrors lib/ticketPricing.ts: free tickets one person may hold for an event. */
export const MAX_FREE_TICKETS_PER_PERSON = 2;

/** Mirrors lib/ticketPricing.ts: free tickets in one order across all ticket types. */
export const FREE_ORDER_CEILING = 10;

/**
 * Quantities at or above this mean "no cap" (the composers store 1,000,000 for
 * an unlimited tier; web lib/ticketScarcity UNLIMITED_QTY is the same number).
 */
export const UNLIMITED_QTY = 1_000_000;

/**
 * A real, displayable capacity, or 0 for "no cap". Unlimited sentinels and
 * absurd typed values (an RSVP cap of 10^22 printed as "0/1e+22 sold") are
 * not a capacity anyone should read.
 */
export function displayCapacity(raw: unknown): number {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 && n < UNLIMITED_QTY ? Math.floor(n) : 0;
}

/**
 * The organizer's "Limit purchase quantity" on a tier (`max_per_order`) as a
 * positive whole number, or null when the tier has no limit. Server routes
 * refuse a line above it (lib/tickets/purchasable tierOrderLimitRefusal); the
 * pickers stop their steppers at it. Mirrors lib/ticketPricing.ts on web.
 */
export function tierMaxPerOrder(tier: { max_per_order?: unknown; maxPerOrder?: unknown } | null | undefined): number | null {
  const n = Number(tier?.max_per_order ?? tier?.maxPerOrder ?? 0);
  return Number.isFinite(n) && n >= 1 ? Math.floor(n) : null;
}

/**
 * Most free tickets one person may claim of a ticket type: the organizer's "Max
 * per person" on it, else the default (2 or the family size). With no tier named
 * the server picks the first free tier, so that one's limit applies.
 */
export function freeClaimCap(
  tiers: Array<{ id?: string; price?: unknown; max_per_order?: unknown; maxPerOrder?: unknown }> | null | undefined,
  tierId?: string | null,
  /** The per-person limit: 2, or the family size on a family-registration event (lib/events/family). */
  base: number = MAX_FREE_TICKETS_PER_PERSON
): number {
  const list = Array.isArray(tiers) ? tiers : [];
  const relevant = tierId
    ? list.filter((t) => String(t.id) === String(tierId))
    : list.filter((t) => tierPrice(t as TierPriceLike) === 0);
  // The organizer's per-person limit on the type, else the default (2 or the family size).
  const first = relevant[0];
  return first ? tierMaxPerOrder(first) ?? base : base;
}

/** A tier is free when its price is exactly zero. */
export function isFreeTier(tier: TierPriceLike | null | undefined): boolean {
  return tierPrice(tier) === 0;
}

/** True when at least one tier in the set costs money. */
export function hasPaidTier(tiers: TierPriceLike[] | null | undefined): boolean {
  return Array.isArray(tiers) && tiers.some((t) => tierPrice(t) > 0);
}

/**
 * Parse an organizer's price INPUT, distinguishing "free" from "not set".
 * Returns 0 for an explicit zero, a positive number for a price, and `null` when
 * the field is blank or unparseable — so a blank field can never be silently
 * saved as a free tier.
 */
export function parseTierPriceInput(raw: string | null | undefined): number | null {
  if (raw == null) return null;
  const trimmed = String(raw).trim();
  if (trimmed === '') return null;
  const n = Number(trimmed);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

/**
 * Classify an event's pricing. Precedence, most to least trustworthy:
 *   1. `is_rsvp` — an explicit free-RSVP event.
 *   2. `has_paid_tiers` — the explicit flag stamped at save time.
 *   3. the embedded `ticket_tiers` array.
 *   4. `ticket_price` — legacy last resort.
 *
 * When the embedded tier set is present it also refines 'paid' vs 'mixed' and
 * supplies `lowestPaidPrice`.
 */
export function resolveEventPricing(
  event: EventPricingLike | null | undefined
): EventPricing {
  const tiers = Array.isArray(event?.ticket_tiers) ? event!.ticket_tiers! : [];
  const knowsTiers = tiers.length > 0;

  const paidTierPrices = tiers.map(tierPrice).filter((p) => p > 0);
  const lowestPaidPrice = paidTierPrices.length > 0 ? Math.min(...paidTierPrices) : null;

  // 1 & 2 — explicit signals.
  const flag = event?.has_paid_tiers;
  const paid =
    event?.is_rsvp === true
      ? false
      : typeof flag === 'boolean'
        ? flag
        : // 3 — derive from the embedded set when we have one.
          knowsTiers
          ? paidTierPrices.length > 0
          : // 4 — legacy docs: the denormalized price is all we have.
            Number(event?.ticket_price ?? 0) > 0;

  if (!paid) {
    return {
      kind: 'free',
      isFreeOnly: true,
      hasPaidTier: false,
      hasFreeTier: true,
      lowestPaidPrice: null,
    };
  }

  // Paid: 'mixed' only when we can actually SEE a free tier alongside. Without an
  // embedded set we stay 'paid' — claiming "mixed" on a guess would advertise a
  // free option that may not exist.
  const hasFreeTier = knowsTiers && tiers.some((t) => tierPrice(t) === 0);
  return {
    kind: hasFreeTier ? 'mixed' : 'paid',
    isFreeOnly: false,
    hasPaidTier: true,
    hasFreeTier,
    lowestPaidPrice,
  };
}

/** Convenience: may this event skip tier selection and go straight to free claim? */
export function isFreeOnlyEvent(event: EventPricingLike | null | undefined): boolean {
  return resolveEventPricing(event).isFreeOnly;
}

/** Major units → integer cents. */
export function toCents(amount: number): number {
  const n = Number(amount);
  return Number.isFinite(n) ? Math.round(n * 100) : 0;
}

/** Integer cents → major units. */
export function fromCents(cents: number): number {
  return Math.round(cents) / 100;
}

export interface TotalSelection {
  /** Unit price in MAJOR units. */
  price: number;
  quantity: number;
}

export interface TotalDiscount {
  /** Percentage off EACH ticket, e.g. 10 for 10%. */
  percentage?: number | null;
  /**
   * Flat amount off EACH ticket, in MAJOR units. Applied only when no percentage.
   * Per ticket, not per order: that is how the server prices a promo (see
   * `calculateDiscount` in the web app's lib/promo-codes.ts, applied to the unit
   * price and then multiplied by the quantity), so a 500 HTG code on 3 tickets
   * takes 1,500 HTG off.
   */
  amount?: number | null;
}

/**
 * Total for a set of selections, in MAJOR units, computed on integer cents so
 * repeated adds and a percentage discount can't accumulate binary-float error.
 * Never returns a negative total.
 *
 * The discount is applied to each UNIT price exactly as the server does it: the
 * per-ticket discount is clamped to the ticket's price, the discounted unit price
 * is rounded to the cent, and only then multiplied by the quantity. Rounding per
 * unit (not on the order total) is what keeps this equal to the amount charged.
 */
export function computeSelectionTotal(
  selections: TotalSelection[],
  discount?: TotalDiscount | null
): number {
  const pct = Number(discount?.percentage ?? 0);
  const flat = Number(discount?.amount ?? 0);
  const hasPct = Number.isFinite(pct) && pct > 0;
  const hasFlat = !hasPct && Number.isFinite(flat) && flat > 0;

  let cents = 0;
  for (const s of selections) {
    const qty = Math.max(0, Math.trunc(Number(s.quantity) || 0));
    if (qty === 0) continue;
    const unitCents = toCents(s.price);
    let offCents = 0;
    if (hasPct) offCents = (unitCents * pct) / 100;
    else if (hasFlat) offCents = toCents(flat);
    offCents = Math.min(Math.max(0, offCents), unitCents);
    const discountedUnitCents = Math.max(0, Math.round(unitCents - offCents));
    cents += discountedUnitCents * qty;
  }

  return fromCents(Math.max(0, cents));
}
