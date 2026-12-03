import { NextResponse } from 'next/server'
import { getCurrentUser } from '@/lib/auth'
import { adminDb } from '@/lib/firebase/admin'
import { canOnEvent } from '@/lib/organizer/context'
import { grantPrivateEventRead, isPrivateEvent } from '@/lib/events/private-access'
import { isLiveTicketStatus } from '@/lib/tickets/status'

export const runtime = 'nodejs'

/**
 * POST /api/events/[id]/private-view: a read pass for a private event.
 *
 * firestore.rules hides a private event's doc from everyone but its org team,
 * its staff, admins and people holding access (lib/events/private-access). A
 * ticket holder's pass (event_access/{eventId}_{uid}) is written when the
 * ticket is issued; this is the catch-all for a ticket issued any other way
 * (a transfer, a door sale, a ticket from before the pass existed). The app
 * calls it when a read of the event is refused, then reads again.
 *
 * Grants only to someone who could read the event anyway: the org team (or a
 * platform admin), the event's staff, an access-code grant holder, or a holder
 * of a ticket for this event. Everyone else gets 403 and learns nothing.
 */
export async function POST(_request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    const user = await getCurrentUser()
    if (!user) return NextResponse.json({ error: 'Not authenticated' }, { status: 401 })

    const { id } = await params
    const eventRef = adminDb.collection('events').doc(String(id || ''))
    const snap = id ? await eventRef.get() : null
    if (!snap?.exists) return NextResponse.json({ error: 'Not found' }, { status: 404 })

    const event = snap.data() || {}
    if (!isPrivateEvent(event)) return NextResponse.json({ ok: true, private: false })

    if (await mayView(user, id, event)) {
      await grantPrivateEventRead(id, user.id)
      return NextResponse.json({ ok: true, private: true })
    }
    // Same answer as a missing event: a stranger learns nothing about it.
    return NextResponse.json({ error: 'Not found' }, { status: 404 })
  } catch (error: any) {
    console.error('private-view error:', error?.message)
    return NextResponse.json({ error: 'Could not check access' }, { status: 500 })
  }
}

async function mayView(user: Awaited<ReturnType<typeof getCurrentUser>> & {}, eventId: string, event: Record<string, any>) {
  if ((await canOnEvent(user, event, 'manage_events')).allowed) return true
  const eventRef = adminDb.collection('events').doc(eventId)
  const [member, grant] = await Promise.all([
    eventRef.collection('members').doc(user.id).get(),
    eventRef.collection('access_grants').doc(user.id).get(),
  ])
  if (member.exists || grant.exists) return true
  const tickets = adminDb.collection('tickets').where('event_id', '==', eventId)
  const [byUser, byAttendee] = await Promise.all([
    tickets.where('user_id', '==', user.id).limit(20).get(),
    tickets.where('attendee_id', '==', user.id).limit(20).get(),
  ])
  // Only a live ticket (valid|confirmed|active): a refunded or cancelled one is no pass.
  return [...byUser.docs, ...byAttendee.docs].some((d) => isLiveTicketStatus(d.data()?.status))
}
