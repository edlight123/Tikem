import { toDate } from '@/lib/postEvent/timing'

const stamp = (d: Date) => d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')

/** A "add to Google Calendar" link for an event (opens in any browser; Apple/Outlook users can import from it). Null without a start time. */
export function googleCalendarUrl(event: { title?: unknown; start_datetime?: unknown; end_datetime?: unknown; venue_name?: unknown; address?: unknown; city?: unknown } | null | undefined): string | null {
  const start = toDate(event?.start_datetime)
  if (!start) return null
  const end = toDate(event?.end_datetime) || new Date(start.getTime() + 2 * 3600_000)
  const where = [event?.venue_name, event?.address || event?.city].filter(Boolean).join(', ')
  const q = new URLSearchParams({
    action: 'TEMPLATE',
    text: String(event?.title || 'Event'),
    dates: `${stamp(start)}/${stamp(end)}`,
    ...(where ? { location: where } : {}),
  })
  return `https://calendar.google.com/calendar/render?${q.toString()}`
}
