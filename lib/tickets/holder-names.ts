/**
 * A NAME ON EVERY TICKET. When one person books several tickets (a family: an
 * adult, a man, a child), each ticket carries the name of the person it is for,
 * so the door list, the attendee list and the scanner show who is coming, not
 * the buyer's name N times (Stephanie, 2026-12-02: "there is only one name per
 * order but there should be a name needed for each ticket").
 *
 *   tickets/{id}.holder_name   the person the ticket is for. Absent on old
 *                              tickets and on single-ticket orders, where the
 *                              buyer (attendee_name) is the holder.
 *
 * The checkout sends `holderNames`: one { tierId, name } per ticket, in the
 * order the buyer filled them in. The server never trusts the ORDER of its own
 * ticket creation to match: names are queued per tier and each issued ticket
 * takes the next name of its own tier (holderNameQueue).
 *
 * Paid orders stage the names server-side (ticket_holder_names_pending/{id},
 * written by create-payment-intent, never client-readable) because a
 * PaymentIntent's metadata cannot hold 10 names; fulfillment reads them when it
 * writes the tickets.
 *
 * Missing names are not an error: an older app or page sends none, and those
 * tickets simply carry the buyer's name as before. The checkout asks for a
 * first and last name per ticket (isFullName) before it sends anything.
 *
 * Pure and dependency-free: imported by checkout pages, the routes and
 * fulfillment. The Expo app keeps a copy in mobile/lib/holderNames.ts.
 */

export const HOLDER_NAME_MAX = 80
/** No order has more tickets than this (the largest per-order cap). */
export const MAX_HOLDER_NAMES = 50
/** PaymentIntent metadata key naming the staged names doc. */
export const PENDING_HOLDER_NAMES_METADATA_KEY = 'holderNamesId'
export const PENDING_HOLDER_NAMES_COLLECTION = 'ticket_holder_names_pending'

export interface HolderNameLine {
  /** '' for an event with no tier docs. */
  tierId: string
  name: string
}

/** Trim, collapse whitespace, cap the length. */
export function cleanHolderName(raw: unknown): string {
  return String(raw ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, HOLDER_NAME_MAX)
}

/**
 * The request's `holderNames`, sanitised: an array of { tierId, name } with a
 * non-empty name, at most `max` long. Anything malformed is dropped, never
 * refused (an empty result means "no names": tickets carry the buyer's name).
 */
export function readHolderNames(raw: unknown, max: number = MAX_HOLDER_NAMES): HolderNameLine[] {
  if (!Array.isArray(raw)) return []
  const out: HolderNameLine[] = []
  for (const item of raw.slice(0, Math.max(0, Math.min(max, MAX_HOLDER_NAMES)))) {
    if (!item || typeof item !== 'object') continue
    const name = cleanHolderName((item as any).name)
    if (!name) continue
    const tierId = String((item as any).tierId ?? '').slice(0, 128)
    out.push({ tierId, name })
  }
  return out
}

/**
 * Hands out names per tier, in order: take(tierId) returns the next name the
 * buyer typed for a ticket of that tier, or '' when there is none.
 */
export function holderNameQueue(lines: HolderNameLine[]): (tierId: string | null | undefined) => string {
  const queues = new Map<string, string[]>()
  for (const l of lines) {
    const k = String(l.tierId || '')
    const q = queues.get(k)
    if (q) q.push(l.name)
    else queues.set(k, [l.name])
  }
  // Names sent without a tier ('' : a single-tier claim, where the server
  // resolves the tier itself) serve any ticket whose own tier has none left.
  return (tierId) => {
    const own = queues.get(String(tierId || ''))
    if (own && own.length) return own.shift() || ''
    const any = queues.get('')
    return (any && any.shift()) || ''
  }
}

/** The person a ticket is for: its holder, a named plus-one, else the buyer. */
export function ticketHolderName(ticket: any): string {
  return String(ticket?.holder_name || ticket?.plus_one_name || ticket?.attendee_name || '').trim()
}
