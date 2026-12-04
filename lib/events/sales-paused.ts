/**
 * "Sales are paused" on the event page (ported from Tikra 338ed37e).
 *
 * The Connect health sweep and card checkout stamp `payout_blocked` on an event
 * whose organizer's Stripe account can't take card payments. In a Stripe
 * Connect market (US/CA/FR) the card is the only rail and it goes to the
 * organizer's own account, so a Buy button would fail at payment: the page
 * says sales are paused instead.
 *
 * A Haiti event never pauses on this marker: it also sells over MonCash,
 * SogePay and the platform card charge (lib/payment-provider), none of which
 * need the organizer's Stripe. Neither writer stamps a Haiti event today; this
 * keeps a stray marker (an event moved from US to HT, an old doc) harmless.
 */
import { cardChargeRailForEventCountry } from '@/lib/payment-provider'

/** Whether the event doc's payout block should reach buyers (the event page). */
export function payoutBlockedForBuyers(data: { payout_blocked?: unknown; country?: unknown } | null | undefined): boolean {
  if (!data || data.payout_blocked !== true) return false
  return cardChargeRailForEventCountry(data.country) === 'stripe_connect'
}

export type AvailabilityState = 'ended' | 'sold_out' | 'paused' | 'community' | 'free' | 'door' | 'available'

/**
 * The event page's "Availability" fact. Paused outranks everything a buyer
 * could still act on, so the fact never reads "Available" over a sidebar that
 * says tickets aren't on sale.
 */
export function availabilityState(s: {
  isPastEvent: boolean
  isSoldOut: boolean
  salesPaused: boolean
  community: boolean
  isFree: boolean
  door: boolean
}): AvailabilityState {
  if (s.isPastEvent) return 'ended'
  if (s.isSoldOut) return 'sold_out'
  if (s.salesPaused) return 'paused'
  if (s.community) return 'community'
  if (s.isFree) return 'free'
  if (s.door) return 'door'
  return 'available'
}
