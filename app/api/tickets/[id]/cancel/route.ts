import { NextResponse } from 'next/server'
import { requireAuth } from '@/lib/auth'
import {
  loadSelfCancelContext,
  ownsTicket,
  quoteSelfCancel,
  selfCancelTicket,
  type SelfCancelQuote,
} from '@/lib/tickets/selfCancel'

export const dynamic = 'force-dynamic'

/**
 * A ticket holder cancels their own ticket (lib/tickets/selfCancel.ts).
 *
 *   GET  /api/tickets/{id}/cancel             the quote: may they, and what comes back
 *   POST /api/tickets/{id}/cancel { expectedAmount }
 *        does it. `expectedAmount` is the refund the holder confirmed (0 for a
 *        "no refund" cancel; omitted for a free ticket). A different figure at
 *        execution (a deadline passed meanwhile) answers 409 'quote_changed'
 *        with the new quote, and nothing is cancelled.
 *
 * Only the holder (attendee_id / user_id), signed in on the web or the app.
 * "Not yours" and "missing" are the same 404, so ids can't be probed.
 */

function quoteBody(q: SelfCancelQuote) {
  if (!q.ok) return { ok: false, code: q.code }
  if (q.kind === 'free') return { ok: true, kind: 'free', eventStartsAt: q.eventStartsAt }
  return {
    ok: true,
    kind: 'paid',
    percent: q.terms.percent,
    amount: q.terms.amount,
    currency: q.terms.currency,
    // Always 0 (owner decision 2026-11-27: Tikèm absorbs card processing). Kept
    // for app builds that still print it.
    processingFee: 0,
    noRefund: q.terms.amount <= 0,
    policy: q.policy,
    schedule: q.schedule.map((s) => ({ percent: s.percent, until: new Date(s.untilMs).toISOString() })),
    eventStartsAt: q.eventStartsAt,
    timezone: q.timezone,
  }
}

const REFUSAL_STATUS: Record<string, number> = {
  not_found: 404,
  quote_changed: 409,
  failed: 502,
}

export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const { user, error } = await requireAuth()
  if (error || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  const { id } = await params
  const ctx = await loadSelfCancelContext(String(id || ''))
  if (!ctx.ticket || !ownsTicket(ctx.ticket, user.id)) {
    return NextResponse.json({ ok: false, code: 'not_found' }, { status: 404 })
  }
  const quote = quoteSelfCancel(ctx.ticket, ctx.event, { nowMs: Date.now() })
  return NextResponse.json(quoteBody(quote))
}

export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const { user, error } = await requireAuth()
    if (error || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const { id } = await params
    const body: any = await req.json().catch(() => ({}))
    const raw = body?.expectedAmount
    const expectedAmount = raw === null || raw === undefined || raw === '' ? null : Number(raw)
    if (expectedAmount !== null && (!Number.isFinite(expectedAmount) || expectedAmount < 0)) {
      return NextResponse.json({ ok: false, code: 'invalid_amount' }, { status: 400 })
    }

    const res = await selfCancelTicket({ ticketId: String(id || ''), userId: user.id, expectedAmount })
    if (res.ok) {
      return NextResponse.json({ ok: true, outcome: res.outcome, amount: res.amount, currency: res.currency })
    }
    return NextResponse.json(
      { ok: false, code: res.code, ...(res.quote ? { quote: quoteBody(res.quote) } : {}) },
      { status: REFUSAL_STATUS[res.code] ?? 409 }
    )
  } catch (e) {
    console.error('[tickets/cancel] failed', e)
    return NextResponse.json({ ok: false, code: 'failed' }, { status: 500 })
  }
}
