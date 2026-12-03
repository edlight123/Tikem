import { randomUUID } from 'crypto'
import { adminDb } from '@/lib/firebase/admin'
import { syncEventDeficitAfterRefund } from '@/lib/payouts/organizer-debt'
import { sendEmail } from '@/lib/email'
import {
  renderEmail,
  appUrl,
  title,
  eventRow,
  quote,
  paragraphHtml,
  strong,
  p,
  gap,
  rowsBlock,
  button,
} from '@/lib/email-kit/layout'
import { COMMON, formatEventWhen, formatMoney, type EmailLang } from '@/lib/email-kit/i18n'
import { resolveEmailLang } from '@/lib/email-kit/recipient'
import { eventInstantIso } from '@/lib/email-templates/reminder'
import { isLiveTicketStatus } from '@/lib/tickets/status'
import {
  ADMIN_REVIEW_REFUND_STATUS,
  isFailedCancellationRefund,
  refundTicket,
  resolveBuyerContact,
  reversePromoterCommission,
  type TicketRefundResult,
} from '@/lib/tickets/refundExecution'
import { notifyAdminsOfQueuedRefunds, notifyAdminsOfRefundReview, type QueuedRefundNotice } from '@/lib/tickets/manualRefundQueue'
import { loadEventAvailability } from '@/lib/payouts/availability-server'
import { eventEndsAt } from '@/lib/payouts/availability'
import { loadRefundCoverageContext, type RefundCoverageContext } from '@/lib/tickets/refundCoverage'
import { eventRefundsRequireAdminApproval, HAITI_MANUAL_APPROVAL } from '@/lib/tickets/refundApprovalPolicy'

/**
 * Cancelling an event is a MONEY operation, not a status flag.
 *
 * Before this existed, cancel wrote `status: 'cancelled'` from the mobile client
 * and nothing else: tickets stayed valid, buyers were never told, and the
 * organizer could still withdraw the takings for an event that never happened.
 *
 * One cancel does all of it, in an order chosen so a partial failure can't pay
 * out money for a dead event:
 *   1. mark the event cancelled  — withdrawals check this and refuse (see
 *      withdraw-bank / withdraw-moncash), so the freeze lands FIRST
 *   2. zero the event's withdrawable earnings
 *   3. refund every live ticket through lib/tickets/refundExecution.ts — the
 *      same planner, claim and refund mechanics as the organizer's per-ticket
 *      refund, so the amount comes from the fields the purchase paths actually
 *      write (`charged_amount` / `charged_currency`, `payment_id`):
 *        - card (`stripe`, `stripe_connect`) refunded now, in the charged
 *          currency; destination charges pull the money back OUT of the
 *          organizer's connected account (reverse_transfer)
 *        - MonCash / NatCash / SogePay voided and queued for an admin
 *        - free / comp voided, nothing to refund
 *   4. tell every affected buyer, in-app and by email
 *   5. reverse promoter commission on every voided ticket (refundTicket does it
 *      for refunded/queued ones; free and failed-held ones are done here), and
 *      send the admins ONE summary of the mobile-money refunds queued by hand
 *
 * WHO MAY CANCEL (organizerSelfCancelBlock): the organizer, only before any
 * money has been withdrawn for the event and before it has ended; after that,
 * only an admin. An organizer's cancellation also runs the refund COVERAGE GATE
 * (lib/tickets/refundCoverage.ts): what their unwithdrawn balance covers is
 * refunded now, the rest goes to refund_reviews for a Tikèm admin. An admin
 * cancellation refunds every buyer regardless, as before.
 *
 * HAITI (lib/tickets/refundApprovalPolicy.ts): for an event whose country needs
 * Tikèm's approval, NO refund is executed by the sweep, by organizer or admin.
 * Every paid ticket goes to refund_reviews ('haiti_manual_approval') with
 * refund_status 'admin_review': the event is still frozen first (step 1), the
 * door refuses an admin_review ticket (lib/scan/checkInTicket.ts) and the payout
 * engine holds its net as a refund in flight. Free tickets are voided as usual.
 *
 * IDEMPOTENT AND RESUMABLE: a big event cannot be refunded inside one request,
 * so the event carries `cancel_state` ('in_progress' -> 'done') and
 * `cancel_progress` ("120 of 400"). The request refunds in batches until its
 * time budget runs out; /api/cron/resume-cancellations carries on every event
 * left 'in_progress' until each paid ticket is refunded, queued or voided.
 * A re-run never pays twice:
 *   - one run per event at a time (a lease on the event doc);
 *   - each ticket is claimed in a transaction before money moves, and
 *     planTicketRefund refuses refunded / refund_pending / in-flight tickets;
 *   - a claim left by a run that died mid-refund is replayed under the same
 *     per-ticket Stripe idempotency key (inside Stripe's 24 h window), so a
 *     refund whose success was never recorded is returned, not repeated;
 *   - each buyer notice is claimed on the ticket (`cancel_notice`) before it is
 *     sent, so nobody hears twice (the one follow-up: the final word after a
 *     "refund pending" notice).
 * Tickets a previous run left `refund_status: 'failed'` are retried by each run.
 */

export type CancelActor = {
  id: string
  email?: string | null
  isAdmin: boolean
}

/**
 * Where a cancellation's refund sweep stands, on events/{id}.cancel_state:
 *   'in_progress' — the event is frozen and the sweep has tickets left (or a run
 *                   timed out); the resume cron picks it up
 *   'done'        — every paid ticket is refunded, queued, held for review or
 *                   voided, and every buyer told
 *   'stalled'     — the cron gave up after MAX_SWEEP_RUNS with tickets it could
 *                   not settle; an admin re-runs the cancel to retry
 */
export type CancelState = 'in_progress' | 'done' | 'stalled'

export type CancelProgress = {
  /** Tickets this cancellation had to act on (fixed on the first run, grows if more appear). */
  total: number
  /** Of those, how many are settled: total - remaining. */
  done: number
  /** Still to refund, void, or waiting on an in-flight claim. */
  remaining: number
  /** Refunds Stripe refused that are held void and retried by the next run. */
  failed: number
  updated_at: string
}

export type CancelOutcome = {
  eventId: string
  /** True when the event was already cancelled and this run only resumed the sweep. */
  alreadyCancelled: boolean
  ticketsAffected: number
  refundsSucceeded: number
  refundsQueuedManual: number
  refundsFailed: number
  /** Organizer cancellation only: refunds the unwithdrawn balance did not cover, held for a Tikèm admin. */
  refundsSentToReview: number
  freeTicketsVoided: number
  /** Tickets already refunded, pending or in flight — left untouched. */
  alreadyHandled: number
  notified: number
  failures: { ticketId: string; reason: string }[]
  /** 'in_progress' when this run ran out of time or left failed refunds: the cron finishes it. */
  cancelState: CancelState
  progress: CancelProgress | null
  /** Another run (the cron, or a second tap) holds the sweep right now; this one did nothing. */
  busy?: boolean
  /**
   * Set when the server-side cancellation stamp on event_earnings could not be
   * written after retries. The event doc is still frozen; re-run the cancel.
   */
  ledgerStampFailed?: string
}

type BuyerNotice =
  | { kind: 'refunded'; amount: number; currency: string }
  | { kind: 'manual'; amount: number; currency: string }
  | { kind: 'pending' }
  | { kind: 'free' }

/** What a cancel request may spend inside its own invocation (the route's maxDuration is 300 s). */
export const CANCEL_REQUEST_BUDGET_MS = 240_000
/** Refund calls in flight at once. A coverage-gated sweep runs one at a time (one shared ledger). */
const SWEEP_BATCH_SIZE = 5
/** A 'processing' claim older than this was left by a run that died mid-refund. */
export const STALE_CLAIM_MS = 15 * 60_000
/**
 * Stripe keeps an idempotency key for 24 h. A dead claim younger than this is
 * retried with the same key (a refund that did go through is replayed, not
 * repeated); an older one goes to reconciliation instead of risking a second refund.
 */
export const IDEMPOTENT_RETRY_WINDOW_MS = 23 * 3_600_000
/** The cron stops retrying after this many runs and leaves the event to an admin. */
export const MAX_SWEEP_RUNS = 36
const LEASE_SLACK_MS = 60_000

export async function cancelEventWithRefunds({
  eventId,
  actor,
  reason,
  budgetMs = CANCEL_REQUEST_BUDGET_MS,
  now = Date.now,
}: {
  eventId: string
  actor: CancelActor
  reason?: string | null
  /** Stop starting new refund batches after this long; the cron resumes the rest. */
  budgetMs?: number
  now?: () => number
}): Promise<CancelOutcome> {
  const startedAt = now()
  const eventRef = adminDb.collection('events').doc(eventId)
  const eventSnap = await eventRef.get()
  if (!eventSnap.exists) throw Object.assign(new Error('Event not found'), { status: 404 })

  const event = eventSnap.data() as any
  const alreadyCancelled = String(event?.status || '').toLowerCase() === 'cancelled'

  const nowIso = new Date().toISOString()

  if (!alreadyCancelled) {
    // 1. FREEZE FIRST. Both withdrawal routes reject a cancelled event, so even if
    // a later step throws, the takings can no longer leave. cancel_state marks
    // the sweep as unfinished until the last ticket is settled, so a timeout
    // part-way is picked up by the resume cron.
    await eventRef.set(
      {
        status: 'cancelled',
        is_published: false,
        cancelled_at: nowIso,
        cancelled_by: actor.id,
        cancelled_by_admin: actor.isAdmin,
        cancellation_reason: reason || null,
        payouts_frozen: true,
        cancel_state: 'in_progress',
        cancel_started_at: nowIso,
        // Buyers notified by this version are marked per ticket (cancel_notice),
        // so a resumed sweep can tell who still has to hear about it.
        cancel_notices_tracked: true,
        updated_at: nowIso,
      },
      { merge: true }
    )
  } else {
    // A re-run resumes the sweep (and retries what a previous run left failed).
    await eventRef.set(
      {
        cancel_state: 'in_progress',
        ...(actor.isAdmin ? { cancel_admin_terms: true } : {}),
        updated_at: nowIso,
      },
      { merge: true }
    )
  }

  // 2. Nothing left to withdraw. Refunded tickets are already excluded when
  // earnings are derived from tickets, but the STORED doc is what withdrawals
  // read, so it has to be zeroed explicitly. Re-applying it on a resume is harmless.
  //
  // This stamp is also the SERVER-SIDE record of the cancellation that the payout
  // availability reads (lib/payouts/availability-server.ts), so it must not be
  // swallowed. Retried; if it still fails the outcome says so and the route
  // answers 500 — the sweep is resumable, so re-running the cancel re-applies it.
  let ledgerStampError: string | null = null
  for (let attempt = 1; attempt <= 3; attempt++) {
    try {
      await adminDb.collection('event_earnings').doc(eventId).set(
        {
          availableToWithdraw: 0,
          settlementStatus: 'cancelled',
          ...(alreadyCancelled ? {} : { cancelledAt: nowIso }),
          updatedAt: nowIso,
        },
        { merge: true }
      )
      ledgerStampError = null
      break
    } catch (e: any) {
      ledgerStampError = String(e?.message || e)
      console.error('[cancelEvent] failed to stamp the earnings ledger', { eventId, attempt, message: ledgerStampError })
    }
  }

  // 3–5. Refund, void and notify, in batches, until the budget runs out.
  const outcome = await runCancellationSweep(eventId, {
    actor,
    reason: reason ?? null,
    deadlineAt: startedAt + budgetMs,
    now,
    alreadyCancelled,
  })
  if (ledgerStampError) outcome.ledgerStampFailed = ledgerStampError
  return outcome
}

/**
 * The resume cron's entry point: carry on a cancellation a request left
 * 'in_progress' (it timed out, or failed refunds wait for a retry). Acts with
 * the terms the event was cancelled under (an admin's cancellation stays ungated).
 */
export async function resumeEventCancellation(
  eventId: string,
  { deadlineAt, now = Date.now }: { deadlineAt: number; now?: () => number }
): Promise<CancelOutcome> {
  return runCancellationSweep(eventId, { actor: null, reason: null, deadlineAt, now, alreadyCancelled: true })
}

type SweepClass =
  /** Live (or a failed cancellation refund): the sweep must refund or void it. */
  | 'work'
  /** A refund claim another run is executing right now. */
  | 'in_flight'
  /** A claim left by a run that died mid-refund, young enough to retry under the same Stripe idempotency key. */
  | 'stale_claim'
  /** Held for a Tikèm admin by this cancellation (refund_reviews). Unscannable, no money moved. */
  | 'held'
  /** Money may have moved but nothing safe is left to retry: refund_reconciliation. Unscannable. */
  | 'unresolved'
  /** Refunded, queued, voided, or never live. */
  | 'done'

/** Where one ticket stands for the cancellation sweep. Pure; exported for tests. */
export function classifyCancelTicket(t: Record<string, any>, nowMs: number): SweepClass {
  const status = String(t?.status ?? '').toLowerCase().trim()
  const rs = String(t?.refund_status ?? '').toLowerCase().trim()
  if (status === 'refunded') return 'done'
  if (isFailedCancellationRefund(t)) return 'work'
  if (!isLiveTicketStatus(status)) return 'done'
  if (rs === 'processing') {
    if (t?.refund_needs_reconciliation === true) return 'unresolved'
    const claimed = Date.parse(String(t?.refund_claimed_at || ''))
    const age = Number.isFinite(claimed) ? nowMs - claimed : Infinity
    if (age < STALE_CLAIM_MS) return 'in_flight'
    if (age < IDEMPOTENT_RETRY_WINDOW_MS) return 'stale_claim'
    return 'unresolved'
  }
  if (rs === 'approved' || rs === 'manual_required') return 'done'
  if (rs === ADMIN_REVIEW_REFUND_STATUS) {
    // Sent to review BY this cancellation: waiting on an admin, not on the sweep.
    // Any other review (an organizer's refund) is superseded by the cancellation.
    return String(t?.refund_reason ?? '') === 'event_cancelled' ? 'held' : 'work'
  }
  return 'work'
}

/**
 * The notice a buyer is owed for the state a ticket is in after this
 * cancellation, or null if the cancellation did not touch it. Used to catch up
 * on a ticket whose refund landed but whose run died before telling the buyer.
 */
function noticeFromTicketState(t: Record<string, any>): BuyerNotice | null {
  const status = String(t?.status ?? '').toLowerCase().trim()
  const rs = String(t?.refund_status ?? '').toLowerCase().trim()
  const byCancellation = String(t?.refund_reason ?? '') === 'event_cancelled'
  if (byCancellation && status === 'refunded' && rs === 'approved') {
    return { kind: 'refunded', amount: Number(t.refund_amount) || 0, currency: String(t.refund_currency || t.currency || 'USD') }
  }
  if (byCancellation && rs === 'manual_required') {
    return { kind: 'manual', amount: Number(t.refund_amount) || 0, currency: String(t.refund_currency || t.currency || 'USD') }
  }
  if (byCancellation && (rs === ADMIN_REVIEW_REFUND_STATUS || rs === 'failed')) return { kind: 'pending' }
  if (status === 'cancelled' && String(t?.cancellation_reason ?? '') === 'event_cancelled') return { kind: 'free' }
  return null
}

/**
 * May this notice go out, given what the buyer was already told? Each buyer
 * hears once; the only follow-up is the final word after a "pending" notice
 * (a refund that failed or waited, then went through).
 */
function noticeAllowed(previous: unknown, next: BuyerNotice['kind']): boolean {
  const prev = String(previous ?? '')
  if (!prev) return true
  return prev === 'pending' && next !== 'pending'
}

async function runCancellationSweep(
  eventId: string,
  {
    actor,
    reason,
    deadlineAt,
    now,
    alreadyCancelled,
  }: {
    actor: CancelActor | null
    reason: string | null
    deadlineAt: number
    now: () => number
    alreadyCancelled: boolean
  }
): Promise<CancelOutcome> {
  const eventRef = adminDb.collection('events').doc(eventId)
  const outcome: CancelOutcome = {
    eventId,
    alreadyCancelled,
    ticketsAffected: 0,
    refundsSucceeded: 0,
    refundsQueuedManual: 0,
    refundsFailed: 0,
    refundsSentToReview: 0,
    freeTicketsVoided: 0,
    alreadyHandled: 0,
    notified: 0,
    failures: [],
    cancelState: 'in_progress',
    progress: null,
  }

  // ONE run at a time per event. Two runs could not refund twice anyway (every
  // ticket is claimed in a transaction, every notice too), but a lease keeps the
  // cron and a second tap from doing the same work side by side.
  const leaseId = randomUUID()
  const lease = await adminDb.runTransaction(async (tx: any) => {
    const snap = await tx.get(eventRef)
    const ev = snap.exists ? ((snap.data() as any) ?? {}) : null
    if (!ev || String(ev.status || '').toLowerCase() !== 'cancelled') return { ok: false as const, ev }
    const until = Date.parse(String(ev.cancel_lease_until || ''))
    if (ev.cancel_lease_id && Number.isFinite(until) && until > now()) return { ok: false as const, ev, busy: true }
    tx.set(
      eventRef,
      {
        cancel_lease_id: leaseId,
        cancel_lease_until: new Date(Math.max(deadlineAt, now()) + LEASE_SLACK_MS).toISOString(),
        cancel_runs: (Number(ev.cancel_runs) || 0) + 1,
      },
      { merge: true }
    )
    return { ok: true as const, ev }
  })
  if (!lease.ok) {
    if (!lease.ev) throw Object.assign(new Error('Event not found'), { status: 404 })
    outcome.busy = Boolean((lease as any).busy)
    outcome.cancelState = (lease.ev.cancel_state as CancelState) || 'in_progress'
    outcome.progress = (lease.ev.cancel_progress as CancelProgress) || null
    return outcome
  }

  try {
    await sweepTickets(eventId, lease.ev, outcome, { actor, reason, deadlineAt, now })
  } finally {
    await adminDb
      .runTransaction(async (tx: any) => {
        const snap = await tx.get(eventRef)
        if ((snap.data() as any)?.cancel_lease_id === leaseId) {
          tx.set(eventRef, { cancel_lease_id: null, cancel_lease_until: null }, { merge: true })
        }
      })
      .catch((e: any) => console.error('[cancelEvent] lease release failed', { eventId, message: e?.message }))
  }
  return outcome
}

async function sweepTickets(
  eventId: string,
  event: Record<string, any>,
  outcome: CancelOutcome,
  {
    actor,
    reason,
    deadlineAt,
    now,
  }: { actor: CancelActor | null; reason: string | null; deadlineAt: number; now: () => number }
): Promise<void> {
  const eventRef = adminDb.collection('events').doc(eventId)
  const nowIso = new Date().toISOString()
  // Buyers see the reason given when the event was first cancelled.
  const buyerReason: string | null = event?.cancellation_reason || reason || null
  const actorId = actor?.id || String(event?.cancelled_by || 'system:cancel-resume')
  // An organizer's own cancellation may only spend what they still have
  // unwithdrawn; the rest waits for a Tikèm admin (refund_reviews). An admin's
  // cancellation (or an admin's resume of one) keeps the admin's terms, the cron too.
  const coverageGated = !(actor?.isAdmin || event?.cancelled_by_admin === true || event?.cancel_admin_terms === true)
  const tracksNotices = event?.cancel_notices_tracked === true

  const refundEvent = {
    id: eventId,
    title: event?.title || null,
    organizer_id: event?.organizer_id || null,
    country: event?.country ?? null,
  }
  // The country gate, decided ONCE for the run. A failed read fails closed:
  // every refund waits for an admin rather than moving money unapproved.
  const requiresAdminApproval = await eventRefundsRequireAdminApproval(eventId, refundEvent.country).catch(
    (e: any) => {
      console.error('[cancelEvent] country gate unavailable; sending refunds to review', { eventId, message: e?.message })
      return true
    }
  )
  const queuedForAdmins: QueuedRefundNotice[] = []
  const sentToReview: Array<Extract<TicketRefundResult, { outcome: 'admin_review' }>> = []

  // The coverage gate's context (the whole event's availability facts) is
  // loaded ONCE for the run, on first use, instead of once per ticket. Each
  // claim transaction still re-reads the ledger (and the tickets, once anything
  // was withdrawn), so sharing it never makes the gate stale. A failed load is
  // forgotten so the next ticket retries it (that ticket fails closed to review).
  let coverageCtx: Promise<RefundCoverageContext> | null = null
  const sharedCoverageContext = () => {
    if (!coverageCtx) {
      coverageCtx = loadRefundCoverageContext(eventId).catch((e) => {
        coverageCtx = null
        throw e
      })
    }
    return coverageCtx
  }

  // 3. Sort every ticket of the event.
  const ticketsSnap = await adminDb.collection('tickets').where('event_id', '==', eventId).get()
  const work: any[] = []
  let inFlight = 0
  for (const doc of ticketsSnap.docs) {
    const data = (doc.data() as any) ?? {}
    let cls = classifyCancelTicket(data, now())
    if (cls === 'stale_claim') {
      // A run died between claiming this ticket and recording its refund. Hand
      // it back as a failed cancellation refund, so refundTicket re-plans it and
      // replays the Stripe call under the SAME idempotency key: if the first call
      // went through, Stripe returns that refund instead of making a second one.
      cls = (await releaseStaleClaim(doc.ref, data)) ? 'work' : 'in_flight'
    }
    if (cls === 'unresolved') await flagUnresolvedClaim(doc.id, eventId, data)
    if (cls === 'work') {
      work.push(doc)
      continue
    }
    if (cls === 'in_flight') inFlight += 1
    outcome.alreadyHandled += 1
    // A ticket settled by an earlier run that died before telling the buyer.
    if (tracksNotices && (cls === 'done' || cls === 'held')) {
      const notice = noticeFromTicketState(data)
      if (notice && noticeAllowed(data.cancel_notice, notice.kind)) {
        if (await notifyBuyerOnce(doc.id, { ticketId: doc.id, ticket: data } as any, notice, event, eventId, buyerReason)) {
          outcome.notified += 1
        }
      }
    }
  }

  const previous = (event?.cancel_progress as CancelProgress | undefined) || null
  const pendingAtStart = work.length + inFlight
  // The first run fixes the total; a later one keeps it ("120 of 400" stays "of 400").
  const total = Math.max(previous ? Number(previous.total) || 0 : pendingAtStart, pendingAtStart)
  let remaining = pendingAtStart
  let failedNow = 0
  const writeProgress = async () => {
    outcome.progress = {
      total,
      done: Math.max(0, total - remaining),
      remaining,
      failed: failedNow,
      updated_at: new Date().toISOString(),
    }
    await eventRef.set({ cancel_progress: outcome.progress }, { merge: true }).catch((e: any) =>
      console.warn('[cancelEvent] progress write failed', { eventId, message: e?.message })
    )
  }
  await writeProgress()

  const processOne = async (doc: any) => {
    const res = await refundTicket(doc.id, {
      coverageContext: sharedCoverageContext,
      reason: 'event_cancelled',
      actorId,
      event: refundEvent,
      onFailure: 'hold',
      cancellation: true,
      cancellationCoverageGate: coverageGated,
      // One summary email for the whole run, sent below.
      notifyAdmins: false,
      requiresAdminApproval,
    })

    let notice: BuyerNotice | null = null
    if (res.outcome === 'refunded') {
      outcome.refundsSucceeded += 1
      notice = { kind: 'refunded', amount: res.amount, currency: res.currency }
    } else if (res.outcome === 'queued') {
      outcome.refundsQueuedManual += 1
      notice = { kind: 'manual', amount: res.amount, currency: res.currency }
      queuedForAdmins.push({
        ticketId: doc.id,
        eventTitle: refundEvent.title,
        amount: res.amount,
        currency: res.currency,
        method: String(res.ticket?.payment_method || 'moncash').toLowerCase(),
        reason: 'event_cancelled',
        needsReview: res.needsReview,
      })
    } else if (res.outcome === 'admin_review') {
      // Not covered by the organizer's unwithdrawn balance: held (it no longer
      // scans, its money cannot be withdrawn) until an admin approves or denies.
      outcome.refundsSentToReview += 1
      sentToReview.push(res)
      notice = { kind: 'pending' }
    } else if (res.outcome === 'failed') {
      outcome.refundsFailed += 1
      failedNow += 1
      outcome.failures.push({ ticketId: doc.id, reason: res.error })
      // The ticket is held void ('hold'), so the sale is dead even though its
      // money is still being chased: no commission on it.
      await reversePromoterCommission(doc.id, 'event_cancelled_refund_failed')
      notice = { kind: 'pending' }
    } else if (res.outcome === 'skipped' && res.reason === 'free') {
      // Free / RSVP / comp — nothing to refund, but the ticket must stop being
      // valid so it can't be scanned at a door that no longer exists.
      try {
        await doc.ref.set(
          { status: 'cancelled', cancelled_at: nowIso, cancellation_reason: 'event_cancelled', updated_at: nowIso },
          { merge: true }
        )
        outcome.freeTicketsVoided += 1
        notice = { kind: 'free' }
        await reversePromoterCommission(doc.id, 'event_cancelled_free')
      } catch (e: any) {
        outcome.refundsFailed += 1
        outcome.failures.push({ ticketId: doc.id, reason: e?.message || 'void_failed' })
      }
    } else {
      // Already refunded, refund pending, in flight (another run claimed it
      // between our read and the claim), or not live: already dealt with.
      outcome.alreadyHandled += 1
      return
    }

    outcome.ticketsAffected += 1

    // 4. Tell the buyer, once. Best-effort per ticket: a bounced email must not
    // stop the remaining refunds.
    if (notice && (await notifyBuyerOnce(doc.id, res, notice, event, eventId, buyerReason))) {
      outcome.notified += 1
    }
  }

  // Batches, so a big event gets through as many refunds as the budget allows
  // and the progress on the event stays current. A coverage-gated sweep goes one
  // ticket at a time: every claim debits the same ledger row.
  const batchSize = coverageGated ? 1 : SWEEP_BATCH_SIZE
  for (let i = 0; i < work.length; i += batchSize) {
    if (now() >= deadlineAt) break
    const batch = work.slice(i, i + batchSize)
    await Promise.all(batch.map(processOne))
    remaining -= batch.length
    await writeProgress()
  }

  // 5. One admin email for every refund this run queued for a manual payout.
  // Best-effort (never throws); the queue docs are the record.
  if (queuedForAdmins.length > 0) await notifyAdminsOfQueuedRefunds(queuedForAdmins)
  // ...and one for the refunds held for review (the queue lists every one).
  if (sentToReview.length > 0) {
    const first = sentToReview[0]
    await notifyAdminsOfRefundReview({
      ticketId: first.ticketId,
      eventTitle: refundEvent.title,
      amount: first.amount,
      currency: first.currency,
      method: String(first.ticket?.payment_method || 'unknown').toLowerCase(),
      reason: `${
        sentToReview.some((r) => r.reviewReason === HAITI_MANUAL_APPROVAL)
          ? `event_cancelled (${HAITI_MANUAL_APPROVAL})`
          : 'event_cancelled_by_organizer'
      } (${sentToReview.length} ticket${sentToReview.length === 1 ? '' : 's'} held for review)`,
      eventCurrency: first.coverage?.currency ?? null,
      shortfallMinor: first.coverage?.shortfallMinor ?? null,
      coverageMinor: first.coverage?.coverageMinor ?? null,
      reviewReason: first.reviewReason,
    })
  }

  // Refunds on an event that was already paid out are organizer debt (netted
  // from the next withdrawal, lib/payouts/organizer-debt.ts). Once per run,
  // not per ticket. Best-effort, never throws.
  await syncEventDeficitAfterRefund(eventId, event?.organizer_id || null)

  // 6. Finished? Re-read rather than trust this run's tally: another run, an
  // admin approval or a webhook may have moved tickets meanwhile.
  const after = await adminDb.collection('tickets').where('event_id', '==', eventId).get()
  let left = 0
  let leftFailedOnly = true
  for (const doc of after.docs) {
    const data = (doc.data() as any) ?? {}
    const cls = classifyCancelTicket(data, now())
    if (cls === 'work' || cls === 'in_flight' || cls === 'stale_claim') {
      left += 1
      if (!isFailedCancellationRefund(data)) leftFailedOnly = false
    }
  }
  remaining = left
  failedNow = after.docs.filter((d: any) => isFailedCancellationRefund((d.data() as any) ?? {})).length
  await writeProgress()

  const runs = Number(event?.cancel_runs || 0) + 1
  let state: CancelState = 'in_progress'
  if (left === 0) state = 'done'
  else if (runs >= MAX_SWEEP_RUNS) {
    // Every remaining ticket is held void (no door admits it, no payout counts
    // it): the cancellation is done and the failed refunds sit with the admins.
    // Anything still live is not: leave it to an admin, loudly.
    state = leftFailedOnly ? 'done' : 'stalled'
    console.error('[cancelEvent] sweep gave up retrying', { eventId, runs, left, state })
  }
  outcome.cancelState = state
  if (state !== 'in_progress') {
    const doneIso = new Date().toISOString()
    // Payouts stay frozen: status 'cancelled' and payouts_frozen are never undone here.
    await eventRef.set(
      {
        cancel_state: state,
        ...(state === 'done' ? { cancel_completed_at: doneIso } : { cancel_stalled_at: doneIso }),
        payouts_frozen: true,
        updated_at: doneIso,
      },
      { merge: true }
    )
  }
}

/** Turn a dead 'processing' claim into a failed cancellation refund (transaction: only if it is still that claim). */
async function releaseStaleClaim(ref: any, seen: Record<string, any>): Promise<boolean> {
  try {
    return await adminDb.runTransaction(async (tx: any) => {
      const snap = await tx.get(ref)
      const cur = (snap.data() as any) ?? {}
      if (
        String(cur.refund_status ?? '').toLowerCase() !== 'processing' ||
        String(cur.refund_claimed_at ?? '') !== String(seen.refund_claimed_at ?? '') ||
        cur.refund_needs_reconciliation === true
      ) {
        return false
      }
      const nowIso = new Date().toISOString()
      tx.set(
        ref,
        {
          status: 'refund_pending',
          refund_status: 'failed',
          refund_error: 'stale_claim_resumed',
          refund_reason: 'event_cancelled',
          updated_at: nowIso,
        },
        { merge: true }
      )
      return true
    })
  } catch (e: any) {
    console.error('[cancelEvent] could not release a stale refund claim', { ticketId: ref?.id, message: e?.message })
    return false
  }
}

/** A dead claim too old to replay safely: one reconciliation record per ticket for an admin. */
async function flagUnresolvedClaim(ticketId: string, eventId: string, data: Record<string, any>): Promise<void> {
  if (data.refund_needs_reconciliation === true) return // recordSettledRefund already filed it
  await adminDb
    .collection('refund_reconciliation')
    .doc(ticketId)
    .set(
      {
        ticketId,
        eventId,
        reason: 'event_cancelled',
        error: 'cancellation_claim_expired',
        claimedAt: data.refund_claimed_at ?? null,
        createdAt: new Date().toISOString(),
        resolved: false,
      },
      { merge: true }
    )
    .catch((e: any) => console.error('[cancelEvent] reconciliation flag failed', { ticketId, message: e?.message }))
}

/**
 * Claim the buyer's notice on the ticket (transaction), then send it. A notice
 * is claimed before it is sent, so two runs can never both send it; a crash in
 * between loses one notice rather than doubling it.
 */
async function notifyBuyerOnce(
  ticketId: string,
  res: TicketRefundResult,
  notice: BuyerNotice,
  event: Record<string, any>,
  eventId: string,
  reason: string | null
): Promise<boolean> {
  const ref = adminDb.collection('tickets').doc(ticketId)
  let claimed = false
  try {
    claimed = await adminDb.runTransaction(async (tx: any) => {
      const snap = await tx.get(ref)
      const cur = (snap.data() as any) ?? {}
      if (!noticeAllowed(cur.cancel_notice, notice.kind)) return false
      tx.set(ref, { cancel_notice: notice.kind, cancel_notified_at: new Date().toISOString() }, { merge: true })
      return true
    })
  } catch (e: any) {
    console.error('[cancelEvent] notice claim failed', { ticketId, message: e?.message })
    return false
  }
  if (!claimed) return false
  return notifyBuyer(res, notice, event, eventId, reason)
}

export type SelfCancelBlock = { status: number; code: string; error: string }

/**
 * May the event's ORGANIZER cancel it themselves? Only before any money has been
 * withdrawn for it and before it has ended (the effective end: the later of the
 * editable end_datetime and what the server-stamped tickets say). Otherwise an
 * admin must: a self-cancel after a payout used to refund buyers out of Tikèm's
 * own funds. Fails closed when the balance cannot be computed.
 */
export async function organizerSelfCancelBlock(
  eventId: string,
  event: Record<string, any>,
  now: Date = new Date()
): Promise<SelfCancelBlock | null> {
  let availability: Awaited<ReturnType<typeof loadEventAvailability>> = null
  try {
    availability = await loadEventAvailability({ eventId, eventData: event, now })
  } catch (e: any) {
    console.error('[cancelEvent] availability failed; refusing organizer self-cancel', { eventId, message: e?.message })
    return {
      status: 503,
      code: 'cancel_balance_unavailable',
      error: 'We could not check this event’s payouts right now. Please try again, or contact support.',
    }
  }
  if (availability && availability.withdrawnMinor > 0) {
    return {
      status: 403,
      code: 'cancel_after_withdrawal',
      error: 'Money has already been withdrawn for this event, so only Tikèm support can cancel it. Please contact support.',
    }
  }
  const endIso = availability?.effectiveEndsAt || eventEndsAt(event)?.toISOString() || null
  const ends = endIso ? Date.parse(endIso) : NaN
  if (!isNaN(ends) && now.getTime() >= ends) {
    return {
      status: 403,
      code: 'cancel_after_event_end',
      error: 'This event has already ended, so only Tikèm support can cancel it. Please contact support.',
    }
  }
  return null
}

async function notifyBuyer(
  res: TicketRefundResult,
  notice: BuyerNotice,
  event: Record<string, any>,
  eventId: string,
  reason: string | null
): Promise<boolean> {
  try {
    const { uid, email } = await resolveBuyerContact(res.ticket || {})
    if (!uid && !email) return false
    if (uid) {
      await adminDb
        .collection('users')
        .doc(uid)
        .collection('notifications')
        .add({
          type: 'event_cancelled',
          title: `${event?.title || 'Event'} was cancelled`,
          message:
            notice.kind === 'free'
              ? 'Your registration has been cancelled.'
              : notice.kind === 'refunded'
                ? 'Your ticket has been cancelled and refunded to your original payment method.'
                : 'Your ticket has been cancelled and your refund is on the way.',
          eventId,
          ticketId: res.ticketId,
          isRead: false,
          createdAt: new Date(),
        })
    }
    if (email) {
      const lang = await resolveEmailLang({ userId: uid, email, event })
      const message = cancellationEmail({ lang, event, reason, notice })
      await sendEmail({ to: email, subject: message.subject, html: message.html })
    }
    return true
  } catch (e) {
    console.error('[cancelEvent] notify failed', res.ticketId, e)
    return false
  }
}

const CANCEL_COPY = {
  en: {
    fallbackTitle: 'your event',
    subject: (e: string) => `Cancelled: ${e}`,
    status: 'Cancelled',
    headline: (e: string) => `${e} was cancelled`,
    preheader: (e: string) => `${e} was cancelled. Here is what happens to your ticket.`,
    reason: 'Reason from the organizer',
    refunded: (m: string) => `Your ticket is cancelled and ${m} has been refunded to your original payment method. It can take 5 to 10 days to appear.`,
    manual: (m: string) => `Your ticket is cancelled and a refund of ${m} is being processed. Mobile-money refunds are sent by hand, so allow a few business days.`,
    pending: "Your ticket is cancelled and your refund is being processed. We'll be in touch if we need anything from you.",
    free: 'Your free registration has been cancelled. Nothing was charged.',
    refund: 'Refund',
    wrong: 'If anything looks wrong, write to us from the Help page and we will sort it out.',
  },
  fr: {
    fallbackTitle: 'votre événement',
    subject: (e: string) => `Annulé : ${e}`,
    status: 'Annulé',
    headline: (e: string) => `${e} est annulé`,
    preheader: (e: string) => `${e} est annulé. Voici ce qu'il advient de votre billet.`,
    reason: "Motif donné par l'organisateur",
    refunded: (m: string) => `Votre billet est annulé et ${m} vous ont été remboursés sur votre moyen de paiement initial. Comptez 5 à 10 jours pour les voir apparaître.`,
    manual: (m: string) => `Votre billet est annulé et un remboursement de ${m} est en cours. Les remboursements mobile money sont envoyés manuellement : comptez quelques jours ouvrés.`,
    pending: 'Votre billet est annulé et votre remboursement est en cours. Nous vous contacterons si nous avons besoin de quoi que ce soit.',
    free: "Votre inscription gratuite est annulée. Rien ne vous a été facturé.",
    refund: 'Remboursement',
    wrong: "Si quelque chose ne va pas, écrivez-nous depuis la page Aide, on s'en occupe.",
  },
  ht: {
    fallbackTitle: 'evènman ou an',
    subject: (e: string) => `Anile: ${e}`,
    status: 'Anile',
    headline: (e: string) => `Yo anile ${e}`,
    preheader: (e: string) => `Yo anile ${e}. Men sa k ap pase ak tikè ou.`,
    reason: 'Rezon òganizatè a bay',
    refunded: (m: string) => `Tikè ou anile, epi yo ranbouse ${m} sou mwayen peman ou te itilize a. Li ka pran 5 a 10 jou pou w wè l.`,
    manual: (m: string) => `Tikè ou anile, epi yon ranbousman ${m} ap trete. Ranbousman mobile money yo voye alamen, kidonk konte kèk jou ouvrab.`,
    pending: 'Tikè ou anile, epi ranbousman ou ap trete. N ap kontakte w si nou bezwen kèk lòt bagay.',
    free: 'Enskripsyon gratis ou an anile. Ou pa t peye anyen.',
    refund: 'Ranbousman',
    wrong: 'Si gen yon bagay ki pa bon, ekri nou sou paj Èd la, n ap regle sa.',
  },
} satisfies Record<EmailLang, unknown>

function cancellationEmail({
  lang,
  event,
  reason,
  notice,
}: {
  lang: EmailLang
  event: Record<string, any>
  reason: string | null
  notice: BuyerNotice
}): { subject: string; html: string } {
  const t = CANCEL_COPY[lang]
  const eventTitle = String(event?.title || '').replace(/[\r\n]+/g, ' ').trim() || t.fallbackTitle
  const posterUrl = String(event?.banner_image_url || '').trim() || null
  const when = formatEventWhen(eventInstantIso(event?.start_datetime), lang, event)
  const sub = [when?.line, [event?.venue_name, event?.city].filter(Boolean).join(', ')].filter(Boolean).join(' · ')
  const money =
    notice.kind === 'refunded' || notice.kind === 'manual' ? formatMoney(notice.amount, notice.currency, lang) : null
  // The amount is bolded inside the sentence; every piece around it is escaped.
  const MARK = '\u0000'
  const sentence =
    notice.kind === 'refunded'
      ? t.refunded(MARK)
      : notice.kind === 'manual'
        ? t.manual(MARK)
        : notice.kind === 'pending'
          ? t.pending
          : t.free
  const bodyHtml = sentence
    .split(MARK)
    .map((part) => escapeHtml(part))
    .join(money ? strong(money) : '')
  const html = renderEmail({
    lang,
    title: t.headline(eventTitle),
    preheader: t.preheader(eventTitle),
    status: { label: t.status, tone: 'red' },
    footer: 'attendee',
    blocks: [
      eventRow(posterUrl, eventTitle, sub),
      gap(28),
      title(t.headline(eventTitle), 34),
      gap(16),
      reason ? quote(t.reason, reason) : '',
      reason ? gap(20) : '',
      paragraphHtml(bodyHtml),
      money ? gap(4) : '',
      money ? rowsBlock([{ label: t.refund, value: money, strong: true }]) : '',
      gap(24),
      p(t.wrong),
      gap(4),
      button(COMMON[lang].findEvents, `${appUrl()}/discover`, 'secondary'),
    ],
  })
  return { subject: t.subject(eventTitle), html }
}

function escapeHtml(value: string) {
  return String(value).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] as string
  )
}
