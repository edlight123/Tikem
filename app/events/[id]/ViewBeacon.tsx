'use client'

import { useEffect } from 'react'

/**
 * Renders nothing. Once the page has loaded, counts one view of this event
 * (POST /api/events/[id]/view; the server dedupes per viewer per day and skips
 * the organizer's own visits). Sends the referrer and the page's query string
 * so the server can say where the view came from (lib/events/view-source.ts);
 * an explicit `?src=` on the link wins. Fire-and-forget: failures are ignored.
 */
/**
 * The page the viewer came from. On a full page load that is
 * document.referrer; after a client-side link inside Tikèm, document.referrer
 * still names the visit's first page, so use the previous history entry
 * (Navigation API, where the browser has it) or just "somewhere on Tikèm".
 */
function previousPage(): string {
  try {
    const nav = performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined
    const landedHere = !nav || new URL(nav.name).pathname === window.location.pathname
    if (landedHere) return document.referrer || ''
    const api = (window as any).navigation
    const index = api?.currentEntry?.index
    const prev = typeof index === 'number' && index > 0 ? api.entries?.()[index - 1]?.url : null
    return typeof prev === 'string' && prev ? prev : `${window.location.origin}/`
  } catch {
    return document.referrer || ''
  }
}

export default function ViewBeacon({ eventId }: { eventId: string }) {
  useEffect(() => {
    const send = () => {
      void fetch(`/api/events/${encodeURIComponent(eventId)}/view`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          referrer: previousPage(),
          search: window.location.search || '',
          src: new URLSearchParams(window.location.search).get('src') || undefined,
        }),
        credentials: 'same-origin',
        keepalive: true,
      }).catch(() => undefined)
    }
    if (document.readyState === 'complete') {
      send()
      return
    }
    window.addEventListener('load', send, { once: true })
    return () => window.removeEventListener('load', send)
  }, [eventId])
  return null
}
