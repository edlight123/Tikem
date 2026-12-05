// Pure: no native imports, so jest can load it. Ported from Tikra (pushUrl.ts).

/**
 * The in-app URL a notification points at (`deepLink` wins over `url`), with a
 * bare path turned into the app scheme. null when the payload carries none.
 */
export function notificationDataUrl(data: unknown): string | null {
  const d: any = data && typeof data === 'object' ? data : null
  const raw =
    (typeof d?.deepLink === 'string' && d.deepLink.trim()) ||
    (typeof d?.url === 'string' && d.url.trim()) ||
    null
  if (!raw) return null
  if (raw.startsWith('tikem://') || raw.startsWith('http://') || raw.startsWith('https://')) return raw
  return raw.startsWith('/') ? `tikem://${raw.slice(1)}` : `tikem://${raw}`
}

/** A link reduced to its path (no scheme, host, query or trailing slash). */
function linkPath(raw: unknown): string | null {
  if (typeof raw !== 'string' || !raw.trim()) return null
  let s = raw.trim()
  s = s.replace(/^tikem:\/\//, '/').replace(/^https?:\/\/[^/]+/, '')
  s = s.split('#')[0].split('?')[0]
  if (!s.startsWith('/')) s = `/${s}`
  if (s.length > 1) s = s.replace(/\/+$/, '')
  return s
}

/**
 * Does this in-app notification (users/{uid}/notifications doc) belong to the
 * push that was tapped? The server writes the inbox item and sends the push
 * separately with the same link (and, for messages, the same thread id), so
 * the push carries no notification id: match on those. A bare "/" link is too
 * broad to match on.
 */
export function notificationMatchesPush(notification: unknown, pushData: unknown): boolean {
  const n: any = notification && typeof notification === 'object' ? notification : null
  const d: any = pushData && typeof pushData === 'object' ? pushData : null
  if (!n || !d) return false
  const messageId = typeof d.messageId === 'string' && d.messageId ? d.messageId : null
  if (messageId && (n.metadata?.messageId === messageId || n.messageId === messageId)) return true
  const pushPath = linkPath(d.url)
  if (!pushPath || pushPath === '/') return false
  return linkPath(n.actionUrl) === pushPath
}
