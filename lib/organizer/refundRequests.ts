/**
 * Refund REQUESTS across an organization's events (READ-ONLY).
 *
 * A buyer asks for a refund through /api/refunds/request (lib/tickets/refundRequest.ts),
 * which records `refund_status: 'requested'` on the ticket. The organizer decides
 * through POST /api/refunds/process; nothing here touches money, statuses or
 * amounts. This module only lists what is already on the tickets so the app's
 * Refund requests screen and the web's /organizer/refunds page read the same rows
 * (GET /api/organizer/refunds).
 *
 * Status, as the organizer sees it:
 *   pending       refund_status 'requested'                 (waits on the organizer)
 *   under_review  'admin_review' or 'processing'              (Tikèm decides / money in flight)
 *   approved      'approved' or 'manual_required'            (refunded, or queued for a manual payout)
 *   denied        'denied'
 *
 * Organizer-initiated refunds (no buyer request) carry the same statuses, so a
 * row only counts as a request when the buyer's request fields are on it.
 */
import { adminDb } from '@/lib/firebase/admin'
import { normalizeCurrency } from '@/lib/money'
import { loadProfiles } from './eventOrdersLoader'
import { buyerIdOf, isGuestTicket, serializeTs, toTicketRow } from './eventOrders'

export type RefundRequestStatus = 'pending' | 'under_review' | 'approved' | 'denied'
/** What a list asks for: one status, everything not pending, or everything. */
export type RefundRequestFilter = RefundRequestStatus | 'processed' | 'all'

export const REFUND_REQUEST_FILTERS: RefundRequestFilter[] = ['pending', 'processed', 'all', 'under_review', 'approved', 'denied']

/** Ticket refund_status values a request can be in. */
export const STORED_REQUEST_STATUSES = ['requested', 'admin_review', 'processing', 'approved', 'manual_required', 'denied'] as const

export const DEFAULT_REFUNDS_PAGE = 30
export const MAX_REFUNDS_PAGE = 100
/** Hard cap on tickets read per call, so one org can't make a request unbounded. */
export const MAX_SCANNED_REQUESTS = 2000
/**
 * Firestore allows 30 disjunctions per query: `event_id in [...]` times
 * `refund_status in [...]` (6 values) keeps each event chunk at 5.
 */
const EVENT_CHUNK = Math.floor(30 / STORED_REQUEST_STATUSES.length)

export interface RefundRequestRow {
  /** The ticket id (what POST /api/refunds/process takes as ticketId). */
  id: string
  ticket_id: string
  status: RefundRequestStatus
  event_id: string
  event_title: string
  event_start: string | null
  attendee_name: string
  attendee_email: string
  /** Face value paid, in `currency` (the ticket's / event's currency). */
  amount: number
  currency: string
  /** What was actually returned, once approved (charged currency). */
  refunded_amount: number | null
  refunded_currency: string | null
  reason: string
  reason_category: string | null
  /** When the buyer asked. */
  created_at: string | null
  processed_at: string | null
}

export interface RefundRequestCounts {
  pending: number
  processed: number
  all: number
}

export interface RefundRequestPage {
  refunds: RefundRequestRow[]
  nextCursor: string | null
  counts: RefundRequestCounts
}

export function mapStoredStatus(value: unknown): RefundRequestStatus | null {
  switch (String(value ?? '').toLowerCase().trim()) {
    case 'requested':
      return 'pending'
    case 'admin_review':
    case 'processing':
      return 'under_review'
    case 'approved':
    case 'manual_required':
      return 'approved'
    case 'denied':
      return 'denied'
    default:
      return null
  }
}

/** A buyer asked (vs. an organizer refunding on their own). */
export function isBuyerRequest(d: Record<string, any>): boolean {
  if (String(d.refund_status || '').toLowerCase() === 'requested') return true
  return Boolean(d.refund_requested_by || d.refund_requested_via || d.refund_reason_category)
}

export function parseFilter(value: unknown): RefundRequestFilter {
  const v = String(value ?? '').trim() as RefundRequestFilter
  return REFUND_REQUEST_FILTERS.includes(v) ? v : 'all'
}

export function matchesFilter(status: RefundRequestStatus, filter: RefundRequestFilter): boolean {
  if (filter === 'all') return true
  if (filter === 'processed') return status !== 'pending'
  return status === filter
}

export function clampLimit(value: unknown): number {
  const n = parseInt(String(value ?? ''), 10)
  if (!Number.isFinite(n)) return DEFAULT_REFUNDS_PAGE
  return Math.min(Math.max(1, n), MAX_REFUNDS_PAGE)
}

/** Newest request first; ties broken by id so the order (and the cursor) is total. */
export function compareRows(a: Pick<RefundRequestRow, 'created_at' | 'id'>, b: Pick<RefundRequestRow, 'created_at' | 'id'>): number {
  const at = a.created_at ? Date.parse(a.created_at) || 0 : 0
  const bt = b.created_at ? Date.parse(b.created_at) || 0 : 0
  if (bt !== at) return bt - at
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** Opaque keyset cursor: the last row's (created_at, id). */
export function encodeCursor(row: Pick<RefundRequestRow, 'created_at' | 'id'>): string {
  return Buffer.from(JSON.stringify([row.created_at || '', row.id]), 'utf8').toString('base64url')
}

export function decodeCursor(cursor: unknown): { created_at: string | null; id: string } | null {
  if (typeof cursor !== 'string' || !cursor) return null
  try {
    const parsed = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'))
    if (!Array.isArray(parsed) || typeof parsed[1] !== 'string' || !parsed[1]) return null
    return { created_at: typeof parsed[0] === 'string' && parsed[0] ? parsed[0] : null, id: parsed[1] }
  } catch {
    return null
  }
}

/**
 * Sort, filter and slice one page. Pure, so the paging contract is testable:
 * every row appears exactly once across pages, in compareRows order.
 */
export function paginate<T extends Pick<RefundRequestRow, 'created_at' | 'id' | 'status'>>(
  rows: T[],
  options: { filter: RefundRequestFilter; limit: number; cursor?: string | null },
): { page: T[]; nextCursor: string | null; counts: RefundRequestCounts } {
  const sorted = rows.slice().sort(compareRows)
  const counts: RefundRequestCounts = {
    pending: sorted.filter((r) => r.status === 'pending').length,
    processed: sorted.filter((r) => r.status !== 'pending').length,
    all: sorted.length,
  }
  const filtered = sorted.filter((r) => matchesFilter(r.status, options.filter))
  const after = decodeCursor(options.cursor)
  const start = after ? filtered.findIndex((r) => compareRows(r, after) > 0) : 0
  const from = start < 0 ? filtered.length : start
  const page = filtered.slice(from, from + options.limit)
  const hasMore = from + options.limit < filtered.length
  return { page, nextCursor: hasMore && page.length ? encodeCursor(page[page.length - 1]) : null, counts }
}

interface EventInfo {
  title: string
  currency: string
  start: string | null
}

async function loadOrgEvents(orgId: string): Promise<Map<string, EventInfo>> {
  const snap = await adminDb
    .collection('events')
    .where('organizer_id', '==', orgId)
    .select('title', 'currency', 'start_datetime')
    .get()
  const out = new Map<string, EventInfo>()
  for (const doc of snap.docs as any[]) {
    const d = doc.data() || {}
    out.set(doc.id, {
      title: String(d.title || ''),
      currency: normalizeCurrency(d.currency, 'HTG'),
      start: serializeTs(d.start_datetime) || null,
    })
  }
  return out
}

/** One event's info (the per-event filter: access was already checked by the caller). */
function eventInfoOf(event: Record<string, any>): EventInfo {
  return {
    title: String(event.title || ''),
    currency: normalizeCurrency(event.currency, 'HTG'),
    start: serializeTs(event.start_datetime) || null,
  }
}

/**
 * The org's refund requests, one page. `orgId` must already be authorized by
 * the caller (app/api/organizer/refunds). With `event`, only that event is read.
 */
export async function listOrgRefundRequests(options: {
  orgId: string
  event?: { id: string; data: Record<string, any> } | null
  filter: RefundRequestFilter
  limit: number
  cursor?: string | null
}): Promise<RefundRequestPage> {
  const events = options.event
    ? new Map([[options.event.id, eventInfoOf(options.event.data)]])
    : await loadOrgEvents(options.orgId)
  const eventIds = Array.from(events.keys())

  const raw: { id: string; data: Record<string, any> }[] = []
  for (let i = 0; i < eventIds.length && raw.length < MAX_SCANNED_REQUESTS; i += EVENT_CHUNK) {
    const chunk = eventIds.slice(i, i + EVENT_CHUNK)
    const snap = await adminDb
      .collection('tickets')
      .where('event_id', 'in', chunk)
      .where('refund_status', 'in', [...STORED_REQUEST_STATUSES])
      .get()
    for (const doc of snap.docs as any[]) {
      const data = doc.data() || {}
      if (isBuyerRequest(data)) raw.push({ id: doc.id, data })
    }
  }

  // Light rows first (no profile reads), then page, then resolve names for the page only.
  const light = raw
    .map(({ id, data }) => {
      const status = mapStoredStatus(data.refund_status)
      if (!status) return null
      return {
        id,
        status,
        created_at: serializeTs(data.refund_requested_at) || serializeTs(data.created_at) || null,
        data,
      }
    })
    .filter(Boolean) as { id: string; status: RefundRequestStatus; created_at: string | null; data: Record<string, any> }[]

  const { page, nextCursor, counts } = paginate(light, options)

  const profiles = await loadProfiles(page.filter(({ data }) => !isGuestTicket(data)).map(({ data }) => buyerIdOf(data)))

  const refunds: RefundRequestRow[] = page.map(({ id, status, created_at, data }) => {
    const eventId = String(data.event_id || '')
    const event = events.get(eventId)
    const profile = isGuestTicket(data) ? null : profiles.get(buyerIdOf(data)) || null
    const row = toTicketRow(id, data, profile, event?.currency || 'HTG')
    const refunded = Number(data.refund_amount)
    return {
      id,
      ticket_id: id,
      status,
      event_id: eventId,
      event_title: event?.title || '',
      event_start: event?.start || null,
      attendee_name: String(data.plus_one_name || '').trim() || row.buyer.name,
      attendee_email: row.buyer.email || String(data.attendee_email || '').trim(),
      amount: row.pricePaid,
      currency: row.currency,
      refunded_amount: status === 'approved' && Number.isFinite(refunded) && refunded > 0 ? refunded : null,
      refunded_currency: status === 'approved' && data.refund_currency ? String(data.refund_currency).toUpperCase() : null,
      reason: String(data.refund_reason || ''),
      reason_category: data.refund_reason_category ? String(data.refund_reason_category) : null,
      created_at,
      processed_at: serializeTs(data.refund_processed_at) || null,
    }
  })

  return { refunds, nextCursor, counts }
}
