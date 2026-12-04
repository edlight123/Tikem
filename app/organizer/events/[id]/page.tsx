import { requireEventPage } from '../../_lib/orgPage'
import { adminDb } from '@/lib/firebase/admin'
import { displayTotalTickets } from '@/lib/events/capacityTotal'
import { isAdmin } from '@/lib/admin'
import { EventCommandCenter } from './EventCommandCenter'
import { normalizeCurrency } from '@/lib/money'
import { loadTicketDocsForEvent } from '@/lib/tickets/loadTicketsForEvent'
import { summarizeEventTickets, ticketCountsAsSold } from '@/lib/organizer/salesSummary'
import { readEventViewStats } from '@/lib/events/views-server'
import { canOnEvent } from '@/lib/organizer/context'
import { isDraftEvent, type DraftDeleteBlock } from '@/lib/events/draftDelete'
import { draftDeleteCheck } from '@/lib/events/draftDeleteServer'

export const revalidate = 0

export default async function EventCommandCenterPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params
  // Owner, org admin/manager, or platform admin (layout already 404s others).
  const { event: eventData, user } = await requireEventPage(id, 'view')

  // "Delete draft" (lib/events/draftDelete): drafts only, for whoever runs
  // events in the event's own org. The full check (every kind of sale, order,
  // hold and money row) runs server-side; a draft that is kept shows why.
  let draftDelete: { blocked: DraftDeleteBlock | null } | null = null
  if (isDraftEvent(eventData) && (await canOnEvent(user, eventData, 'manage_events')).allowed) {
    // A failed check hides the action rather than guess either way.
    draftDelete = await draftDeleteCheck(id, eventData)
      .then((blocked) => ({ blocked }))
      .catch(() => null)
  }

  // "Cancel event": a published (or once-published) event that isn't cancelled
  // yet, for whoever runs events in its own org. The route
  // (POST /api/events/[id]/cancel) re-checks everything and has the last word.
  const canCancel =
    !draftDelete &&
    !isDraftEvent(eventData) &&
    String((eventData as any)?.status || '').toLowerCase() !== 'cancelled' &&
    (await canOnEvent(user, eventData, 'manage_events')).allowed

  // Fetch tickets for this event (supports legacy `eventId` field too).
  // Page views (lib/events/views.ts) load alongside; zeros on any failure.
  const [ticketDocs, views] = await Promise.all([loadTicketDocsForEvent(id), readEventViewStats(id, eventData)])
  const ticketDatas = ticketDocs.map((doc: any) => doc.data() || {})

  const tickets = ticketDocs.map((doc: any) => {
    const data = doc.data()
    return {
      id: doc.id,
      price_paid: data.price_paid || 0,
      currency: data.currency || null,
      status: data.status || 'active',
      checked_in_at: data.checked_in_at?.toDate?.()?.toISOString() || data.checked_in_at,
      purchased_at: data.purchased_at?.toDate?.()?.toISOString() || data.purchased_at,
      tier_id: data.tier_id,
      // Live (valid / confirmed / active): refunded and cancelled never count.
      sold: ticketCountsAsSold(data),
    }
  })

  // Fetch ticket tiers
  const tiersSnapshot = await adminDb
    .collection('ticket_tiers')
    .where('event_id', '==', id)
    .get()

  const tiers = tiersSnapshot.docs.map((doc: any) => {
    const data = doc.data()
    return {
      id: doc.id,
      name: data.name,
      price: data.price || 0,
      quantity: data.total_quantity || 0,
      description: data.description,
      sold: data.sold_quantity || 0
    }
  })

  // Convert Firestore Timestamps to ISO strings
  const convertTimestamp = (value: any): string => {
    if (!value) return new Date().toISOString()
    if (value.toDate && typeof value.toDate === 'function') {
      return value.toDate().toISOString()
    }
    if (typeof value === 'string') return value
    if (value instanceof Date) return value.toISOString()
    return new Date().toISOString()
  }

  const event = {
    id,
    title: eventData.title,
    description: eventData.description,
    start_datetime: convertTimestamp(eventData.start_datetime),
    end_datetime: convertTimestamp(eventData.end_datetime),
    venue_name: eventData.venue_name,
    address: eventData.venue_address || eventData.address,
    city: eventData.city,
    // The venue's zone (eventZone): the overview prints the venue's wall clock.
    country: (eventData as any).country || null,
    timezone: typeof (eventData as any).timezone === 'string' ? (eventData as any).timezone : null,
    commune: eventData.commune,
    is_online: eventData.is_online || false,
    meeting_url: eventData.meeting_url,
    banner_image_url: eventData.banner_image || eventData.banner_image_url,
    category: eventData.category,
    is_published: eventData.is_published || false,
    currency: eventData.currency || null,
    max_attendees: eventData.max_attendees || 0,
    created_at: convertTimestamp(eventData.created_at),
    updated_at: convertTimestamp(eventData.updated_at),
    organizer_id: eventData.organizer_id,
    status: String((eventData as any)?.status || ''),
    // A big cancellation refunds in the background (lib/events/cancel.ts).
    cancel_state: (eventData as any)?.cancel_state ? String((eventData as any).cancel_state) : null,
    cancel_progress: (eventData as any)?.cancel_progress
      ? {
          done: Number((eventData as any).cancel_progress.done) || 0,
          total: Number((eventData as any).cancel_progress.total) || 0,
        }
      : null,
  }

  // Live tickets only: a refunded or refund-pending ticket is not a sale.
  const eventCurrency = normalizeCurrency(eventData.currency, 'HTG')
  const sales = summarizeEventTickets(ticketDatas, eventCurrency)
  const ticketsSold = sales.ticketsSold
  const checkedIn = sales.checkedIn
  const revenueByCurrencyCents = sales.revenueByCurrencyCents
  const revenueCents = revenueByCurrencyCents[eventCurrency] || 0

  const stats = {
    ticketsSold,
    // The event-wide cap across ticket types wins (lib/events/capacityTotal.ts): "x / 100".
    capacity: displayTotalTickets(eventData),
    revenueCents,
    revenueByCurrencyCents,
    currency: eventCurrency,
    checkedIn,
    views: views.total,
    viewsToday: views.today,
  }

  return (
    <div className="bg-canvas">      <EventCommandCenter 
        event={event} 
        stats={stats}
        tickets={tickets}
        tiers={tiers}
        draftDelete={draftDelete}
        canCancel={canCancel}
      />
    </div>
  )
}
