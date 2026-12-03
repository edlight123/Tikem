import { isLiveTicketStatus } from '@/lib/tickets/status'
import { isDemoMode, DEMO_TICKETS, DEMO_EVENTS } from '@/lib/demo'
import { createClient } from '@/lib/firebase-db/server'
import TicketsListClient from './TicketsListClient'

function serializeTimestamps(obj: any): any {
  if (!obj || typeof obj !== 'object') return obj
  if (obj.toDate && typeof obj.toDate === 'function') {
    return obj.toDate().toISOString()
  }
  if (Array.isArray(obj)) {
    return obj.map(item => serializeTimestamps(item))
  }
  const serialized: any = {}
  for (const key in obj) {
    if (Object.prototype.hasOwnProperty.call(obj, key)) {
      serialized[key] = serializeTimestamps(obj[key])
    }
  }
  return serialized
}

export default async function MyTicketsList({ userId }: { userId: string }) {
  let eventsWithTickets: any[] = []

  if (isDemoMode()) {
    const ticketsByEvent = new Map()
    DEMO_TICKETS.forEach(ticket => {
      if (!ticketsByEvent.has(ticket.event_id)) {
        ticketsByEvent.set(ticket.event_id, [])
      }
      ticketsByEvent.get(ticket.event_id).push(ticket)
    })

    eventsWithTickets = Array.from(ticketsByEvent.entries()).map(([eventId, tickets]) => {
      const event = DEMO_EVENTS.find(e => e.id === eventId)
      return {
        event,
        tickets,
        ticketCount: (tickets as any[]).length
      }
    })
  } else {
    try {
      const supabase = await createClient()
      // Only this person's tickets (never the whole collection), and only the ones that still
      // work: a cancelled or refunded ticket is not a pass and must not inflate the card.
      const ticketsQuery = await supabase.from('tickets').select('*').eq('attendee_id', userId)
      if (ticketsQuery.error) {
        throw ticketsQuery.error
      }
      const ticketsData = (ticketsQuery.data || []).filter((t: any) => isLiveTicketStatus(t.status) || ['checked_in', 'used'].includes(String(t.status || '').toLowerCase()))

      if (!ticketsData || ticketsData.length === 0) {
        eventsWithTickets = []
      } else {
        // Just the events these tickets belong to.
        const eventIds = Array.from(new Set(ticketsData.map((t: any) => String(t.event_id)).filter(Boolean)))
        const eventRows = await Promise.all(
          eventIds.map(async (id) => {
            const r = await supabase.from('events').select('*').eq('id', id).single()
            return r.error ? null : r.data
          })
        )
        const eventsData = eventRows.filter(Boolean) as any[]
        const ticketsByEvent = new Map()

        ticketsData.forEach((ticket: any) => {
          if (!ticketsByEvent.has(ticket.event_id)) {
            ticketsByEvent.set(ticket.event_id, [])
          }
          ticketsByEvent.get(ticket.event_id).push(ticket)
        })

        eventsWithTickets = Array.from(ticketsByEvent.entries()).map(([eventId, tickets]) => {
          const event = eventsData?.find((e: any) => e.id === eventId)
          const serializedEvent = event ? serializeTimestamps(event) : null
          return {
            event: serializedEvent,
            ticketCount: (tickets as any[]).length
          }
        }).filter(item => item.event)
      }
    } catch (err) {
      // Surface load failures to the route error boundary (app/tickets/error.tsx)
      // instead of silently rendering an empty "no tickets" state.
      console.error('Failed to load tickets:', err)
      throw new Error("We couldn't load your tickets. Please try again.")
    }
  }

  // Separate upcoming and past events
  const now = new Date()
  const upcomingEvents = eventsWithTickets
    .filter(item => new Date(item.event.start_datetime) >= now)
    .sort((a, b) => new Date(a.event.start_datetime).getTime() - new Date(b.event.start_datetime).getTime())

  const pastEvents = eventsWithTickets
    .filter(item => new Date(item.event.start_datetime) < now)
    .sort((a, b) => new Date(b.event.start_datetime).getTime() - new Date(a.event.start_datetime).getTime())

  return <TicketsListClient upcomingEvents={upcomingEvents} pastEvents={pastEvents} />
}
