/**
 * "Sales are paused" on the app's event page: mirror of the web
 * lib/events/sales-paused.ts (payoutBlockedForBuyers).
 *
 * The Connect health sweep and card checkout stamp `payout_blocked` on an event
 * whose organizer's Stripe account can't take card payments. In a Stripe
 * Connect market (US/CA/FR) the card is the only rail and it pays the
 * organizer's own account, so a Buy button would fail at payment: the page
 * says sales are paused instead.
 *
 * A Haiti event never pauses on this marker: it also sells over MonCash,
 * SogePay and the platform card charge, none of which need the organizer's
 * Stripe.
 */
import { normalizeSupportedCountry, providerForCountry } from './countrySupport';

export function payoutBlockedForBuyers(
  data: { payout_blocked?: unknown; country?: unknown } | null | undefined
): boolean {
  if (!data || data.payout_blocked !== true) return false;
  if (normalizeSupportedCountry(data.country) === 'HT') return false;
  return providerForCountry(data.country) === 'stripe_connect';
}

/**
 * Paused only when every way in is a paid card ticket: a free type next to
 * the paid ones, or pay-at-the-door, still works (same rule as the web page).
 */
export function salesPausedForEvent(
  event: { payout_blocked?: unknown; country?: unknown } | null | undefined,
  s: { pricingKind: string; payAtDoor: boolean; sellsOutside: boolean }
): boolean {
  if (s.payAtDoor || s.sellsOutside || s.pricingKind !== 'paid') return false;
  return payoutBlockedForBuyers(event);
}
