import { normalizeCountryCode } from '@/lib/payment-provider'

export type EventCurrency = 'USD' | 'CAD' | 'HTG' | 'EUR'

/**
 * Currencies an event may be priced in, per country. Mirrors
 * `isCurrencyAllowedForCountry` in firestore.rules exactly (which already
 * accepted FR → EUR before this module did) and the `currencies` column of
 * lib/country-support.ts:
 *
 *   HT → USD or HTG   (HTG is charged as USD at the Stripe/Sogepay rate)
 *   US → USD
 *   CA → CAD
 *   FR → EUR
 *   anything else → USD
 *
 * Haiti keeps USD first so `normalizeEventCurrencyForCountry('HT', junk)` still
 * falls back to USD, as it always has; the composer picks HTG as the Haiti
 * DEFAULT separately (country-support's `defaultCurrency`).
 */
export function getAllowedEventCurrencies(country: unknown): EventCurrency[] {
  const code = normalizeCountryCode(country)
  if (code === 'CA') return ['CAD']
  if (code === 'US') return ['USD']
  if (code === 'FR') return ['EUR']
  if (code === 'HT') return ['USD', 'HTG']
  return ['USD']
}

export function normalizeEventCurrencyForCountry(country: unknown, currency: unknown): EventCurrency {
  const allowed = getAllowedEventCurrencies(country)
  const upper = String(currency || '').trim().toUpperCase() as EventCurrency
  if (allowed.includes(upper)) return upper
  return allowed[0]
}

export function isEventCurrencyAllowedForCountry(country: unknown, currency: unknown): boolean {
  const allowed = getAllowedEventCurrencies(country)
  const upper = String(currency || '').trim().toUpperCase() as EventCurrency
  return allowed.includes(upper)
}

const KNOWN_CURRENCIES: readonly EventCurrency[] = ['USD', 'CAD', 'HTG', 'EUR']

/**
 * Why a card checkout in this event currency is refused, or null when it may
 * go ahead (safety net, ported from Tikra 09178d6e): the event's currency must
 * be one its country allows (getAllowedEventCurrencies: HT is USD or HTG, HTG
 * being charged as USD; US is USD; CA is CAD; FR is EUR). Publishing and
 * firestore.rules already refuse anything else, so no live event should land
 * here. A legacy event with no country is let through on a known currency,
 * never on an unknown one.
 */
export function checkoutCurrencyRefusal(
  event: { country?: unknown } | null | undefined,
  eventCurrency: string
): { expected: string; error: string } | null {
  const currency = String(eventCurrency || '').trim().toUpperCase()
  const code = normalizeCountryCode(event?.country)
  const ok = code
    ? isEventCurrencyAllowedForCountry(code, currency)
    : (KNOWN_CURRENCIES as readonly string[]).includes(currency)
  if (ok) return null
  return {
    expected: code ? getAllowedEventCurrencies(code).join('/') : KNOWN_CURRENCIES.join('/'),
    error: `Tickets for this event can't be paid for online right now (it is priced in ${currency || 'no currency'}). Please contact the organizer.`,
  }
}
