/** Pure (no server imports): checkout, account creation and readiness share it. */

/**
 * Connected-account countries whose organizers are the MERCHANT OF RECORD for
 * their own card sales on this (Canadian) platform: their sales are destination
 * charges with `on_behalf_of` = the organizer's account
 * (docs.stripe.com/connect/destination-charges#settlement-merchant). The charge
 * then settles in the organizer's country and currency, on that country's
 * Stripe pricing (domestic US pricing, EU pricing for France) instead of a
 * Canadian platform's cross-border + FX pricing.
 *
 *   US: Stripe does not let this Canadian platform TRANSFER to US accounts
 *       (Dashboard → Connect → Onboarding options: "Transfers can't be added to
 *       accounts in these countries. We added payments instead: United
 *       States"), so US accounts carry card_payments only and on_behalf_of is
 *       what makes their sales work at all. Ported from Tikra 6b9f7552.
 *   FR: owner decision 2026-12-04. FR accounts on a CA platform CAN receive
 *       transfers and keep requesting them; on_behalf_of only needs
 *       card_payments active. It is what lets the FR fee model (2% + €0.39 since 2026-12-04)
 *       pay for itself (EU card pricing, no CA cross-border + FX surcharge).
 *
 * Canada and Haiti are unchanged: Canada keeps plain destination charges;
 * Haiti card sales are charged on Tikèm's own Stripe account (no destination).
 */
export const SETTLEMENT_MERCHANT_COUNTRIES: ReadonlySet<string> = new Set(['US', 'FR'])

/**
 * Connected-account countries this platform cannot transfer to at all: their
 * accounts request card_payments only (asking for transfers would fail).
 * Always a subset of SETTLEMENT_MERCHANT_COUNTRIES.
 */
export const NO_TRANSFERS_COUNTRIES: ReadonlySet<string> = new Set(['US'])

function code(country: unknown): string {
  return String(country || '').trim().toUpperCase()
}

/** Tikèm's platform account is Canadian: the merchant of record whenever on_behalf_of is not set. */
export const PLATFORM_MERCHANT_COUNTRY = 'CA'

/**
 * The country of the merchant of record for a sale, which is what Apple Pay and
 * Google Pay must declare as `merchantCountryCode`. With on_behalf_of it is the
 * organizer's account country (US, FR); otherwise the platform's (CA), which
 * also covers Haiti card sales on Tikèm's own account. Ported from Tikra 91a45f0d.
 */
export function merchantCountryForSale(onBehalfOf: boolean, organizerCountry: unknown): string {
  const country = code(organizerCountry)
  return onBehalfOf && /^[A-Z]{2}$/.test(country) ? country : PLATFORM_MERCHANT_COUNTRY
}

/** Does a connected account in this country take its sales with on_behalf_of? */
export function needsSettlementMerchant(country: unknown): boolean {
  return SETTLEMENT_MERCHANT_COUNTRIES.has(code(country))
}

/** Should account creation request the `transfers` capability for this country? */
export function requestsTransfersCapability(country: unknown): boolean {
  return !NO_TRANSFERS_COUNTRIES.has(code(country))
}

/**
 * What the BUYER's card statement shows on a settlement-merchant sale. With
 * on_behalf_of the connected account's descriptor is used, not the platform's
 * (docs.stripe.com/connect/statement-descriptors), so organizer accounts in
 * those countries are created with Tikèm's: a recognisable descriptor is the
 * cheapest defence against "I don't recognise this charge" chargebacks.
 * Stripe's rules: Latin only, no < > \ ' " *, full descriptor 5–22 characters
 * with at least one letter, prefix 2–10 characters.
 */
export const SETTLEMENT_MERCHANT_STATEMENT_DESCRIPTOR = 'TIKEM'
export const SETTLEMENT_MERCHANT_STATEMENT_DESCRIPTOR_PREFIX = 'TIKEM'
