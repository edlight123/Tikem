import { NextResponse } from 'next/server'
import { FieldValue } from 'firebase-admin/firestore'
import { requireAuth } from '@/lib/auth'
import { adminDb } from '@/lib/firebase/admin'
import { isLiveTicketStatus } from '@/lib/tickets/status'
import { returnSeatForRefundedTicket } from '@/lib/tickets/seatReturn'
import { closeApprovedRequestAfterCancel } from '@/lib/attend-requests/server'
import { toDate } from '@/lib/postEvent/timing'

export const dynamic = 'force-dynamic'

/**
 * POST /api/tickets/cancel-rsvp  { eventId }
 *
 * The attendee gives back their FREE ticket(s) for an event (owner feedback:
 * "there's no way to cancel my RSVP"). Only the caller's own, free, live,
 * not-checked-in tickets, and only before the event starts. Each becomes
 * `cancelled`; the seats go back to inventory when the claim recorded its
 * reservation (claims and comps since 2026-11-16), wallet passes are voided,
 * an approved approval-list request reopens, and the once-per-event claim lock
 * reopens by itself because every ticket it issued is now void. Paid tickets
 * are refunds, not this.
 */
export async function POST(req: Request) {
  try {
    const { user, error } = await requireAuth()
    if (error || !user) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    const body: any = await req.json().catch(() => null)
    const eventId = typeof body?.eventId === 'string' ? body.eventId.trim() : ''
    if (!eventId) return NextResponse.json({ error: 'eventId is required' }, { status: 400 })

    const eventSnap = await adminDb.collection('events').doc(eventId).get()
    if (!eventSnap.exists) return NextResponse.json({ error: 'Event not found' }, { status: 404 })
    const start = toDate(eventSnap.data()?.start_datetime)
    if (start && start.getTime() <= Date.now()) {
      return NextResponse.json({ error: 'This event has already started', code: 'event_started' }, { status: 409 })
    }

    const own = await adminDb.collection('tickets').where('attendee_id', '==', user.id).get()
    const mine = (own.docs as any[]).filter((d) => {
      const t = d.data() || {}
      return (
        String(t.event_id || '') === eventId &&
        Number(t.price_paid ?? 0) === 0 &&
        isLiveTicketStatus(t.status) &&
        !(t.checked_in === true || t.checked_in_at)
      )
    })
    if (mine.length === 0) {
      return NextResponse.json({ error: 'No RSVP to cancel', code: 'nothing_to_cancel' }, { status: 404 })
    }

    const now = new Date().toISOString()
    const batch = adminDb.batch()
    for (const d of mine) {
      batch.update(d.ref, {
        status: 'cancelled',
        cancelled_at: now,
        cancelled_by: user.id,
        cancel_reason: 'rsvp_cancelled',
        updated_at: FieldValue.serverTimestamp(),
      })
    }
    await batch.commit()

    // Give the seats back, one ticket at a time (lib/tickets/seatReturn): each
    // ticket is stamped before its seat is released, so a seat returns exactly
    // once whatever else touches the ticket later, and its wallet pass is voided.
    for (const d of mine) {
      await returnSeatForRefundedTicket(d.id, { logPrefix: '[cancel-rsvp]' })
    }
    // An approval-list guest who gave every ticket back can ask again.
    await closeApprovedRequestAfterCancel(eventId, user.id)

    return NextResponse.json({ ok: true, cancelled: mine.length })
  } catch (error) {
    console.error('[cancel-rsvp] failed', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
