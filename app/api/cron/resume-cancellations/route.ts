/**
 * Every 5 minutes: finish event cancellations a request could not finish.
 *
 * POST /api/events/[id]/cancel refunds in batches until its time budget runs
 * out and leaves the event `cancel_state: 'in_progress'` (also when a Stripe
 * refund failed and waits for a retry). This picks up each such event and runs
 * the same sweep (lib/events/cancel.ts) until every paid ticket is refunded,
 * queued or voided, then the event is marked 'done'. The sweep's lease, ticket
 * claims and notice claims make it safe to race a request on the same event.
 */
import { NextResponse } from 'next/server'
import { adminDb } from '@/lib/firebase/admin'
import { isAuthorizedCronRequest } from '@/lib/cron-auth'
import { resumeEventCancellation } from '@/lib/events/cancel'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

/** Stop starting new work after this; the next run carries on. */
const RUN_BUDGET_MS = 240_000
/** Events looked at per run (oldest first is not guaranteed; the rest wait 5 minutes). */
const MAX_EVENTS_PER_RUN = 20

export async function GET(request: Request) {
  if (!isAuthorizedCronRequest(request)) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const startedAt = Date.now()
  const deadlineAt = startedAt + RUN_BUDGET_MS

  const snap = await adminDb
    .collection('events')
    .where('cancel_state', '==', 'in_progress')
    .limit(MAX_EVENTS_PER_RUN)
    .get()

  const results: Array<Record<string, unknown>> = []
  for (const doc of snap.docs) {
    if (Date.now() >= deadlineAt) break
    try {
      const out = await resumeEventCancellation(doc.id, { deadlineAt })
      results.push({
        eventId: doc.id,
        state: out.cancelState,
        busy: Boolean(out.busy),
        refunded: out.refundsSucceeded,
        queued: out.refundsQueuedManual,
        review: out.refundsSentToReview,
        voided: out.freeTicketsVoided,
        failed: out.refundsFailed,
        notified: out.notified,
        remaining: out.progress?.remaining ?? null,
      })
    } catch (e: any) {
      console.error('[cron/resume-cancellations] sweep failed', { eventId: doc.id, message: e?.message })
      results.push({ eventId: doc.id, error: String(e?.message || e) })
    }
  }

  return NextResponse.json({ ok: true, events: snap.size, results })
}
