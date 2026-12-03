/**
 * Where an event page view came from: one of a few plain buckets an organizer
 * can act on. Pure (no DOM, no Firestore), shared by the web beacon, the view
 * endpoint and the tests; the app keeps a mirror in mobile/lib/eventViews.ts.
 *
 *   share      a link shared on a social or messaging app (referrer is one)
 *   tracking   a tracking link (?t=), a promoter link (?ref=) or utm_* tags
 *   tikem      Tikèm's own feeds: home, discover, categories, places, saved
 *   search     Tikèm search, or a search engine
 *   organizer  the organizer's own profile page
 *   direct     typed, bookmarked, a notification, another website, or unknown
 *
 * Nothing here trusts the client: the endpoint only keeps a value that is one
 * of these names, and anything else becomes `direct`.
 */

export const VIEW_SOURCES = ['share', 'tracking', 'tikem', 'search', 'organizer', 'direct'] as const
export type ViewSource = (typeof VIEW_SOURCES)[number]

export function normalizeViewSource(raw: unknown): ViewSource | null {
  const v = typeof raw === 'string' ? raw.trim().toLowerCase() : ''
  return (VIEW_SOURCES as readonly string[]).includes(v) ? (v as ViewSource) : null
}

const SOCIAL_HOSTS =
  /(^|\.)(facebook\.com|fb\.com|fb\.me|messenger\.com|instagram\.com|l\.instagram\.com|whatsapp\.com|wa\.me|t\.co|twitter\.com|x\.com|tiktok\.com|linkedin\.com|lnkd\.in|reddit\.com|t\.me|telegram\.org|snapchat\.com|threads\.net|pinterest\.[a-z.]+|youtube\.com|discord\.com|discord\.gg|bsky\.app|lm\.facebook\.com|m\.facebook\.com)$/i
const SEARCH_HOSTS = /(^|\.)(google\.[a-z.]+|bing\.com|duckduckgo\.com|search\.yahoo\.com|yahoo\.com|ecosia\.org|yandex\.[a-z.]+|baidu\.com|search\.brave\.com|qwant\.com|startpage\.com)$/i
// The app (android-app://com.whatsapp etc.) also reports messaging apps as the referrer.
const SOCIAL_APP = /^android-app:\/\/(com\.whatsapp|com\.facebook\.|com\.instagram|org\.telegram|com\.twitter|com\.zhiliaoapp|com\.snapchat|com\.linkedin)/i

function parseUrl(raw: string): URL | null {
  try {
    return new URL(raw)
  } catch {
    return null
  }
}

/** Tracking parameters on the page's own URL (`?t=`, `?ref=`, `utm_*`). */
export function hasTrackingParams(search: string | URLSearchParams | null | undefined): boolean {
  if (!search) return false
  const params = typeof search === 'string' ? new URLSearchParams(search.startsWith('?') ? search.slice(1) : search) : search
  for (const key of ['t', 'ref', 'utm_source', 'utm_medium', 'utm_campaign']) {
    if ((params.get(key) || '').trim()) return true
  }
  return false
}

/** A Tikèm path (same-site referrer) → bucket. */
export function sourceFromTikemPath(pathname: string, search = ''): ViewSource {
  const path = String(pathname || '/').toLowerCase()
  const q = new URLSearchParams(search.startsWith('?') ? search.slice(1) : search)
  if (path.startsWith('/search') || (q.get('q') || '').trim()) return 'search'
  if (path.startsWith('/profile/organizer/') || path.startsWith('/organizers/')) return 'organizer'
  // Another event page (the "more like this" rail), feeds, places, saved, home.
  return 'tikem'
}

export interface ClassifyInput {
  /** An explicit bucket from the client (the app knows its previous screen). */
  src?: unknown
  /** document.referrer on the web; absent in the app. */
  referrer?: unknown
  /** The event page's own query string (web). */
  search?: string | null
  /** Tikèm's own hosts, so a same-site referrer is not "another site". */
  selfHosts?: readonly string[]
}

/**
 * The bucket for one view. Order: tracking params on the URL win (the
 * organizer made that link on purpose), then an explicit valid `src`, then the
 * referrer, then `direct`.
 */
export function classifyViewSource(input: ClassifyInput): ViewSource {
  if (hasTrackingParams(input.search)) return 'tracking'
  const explicit = normalizeViewSource(input.src)
  if (explicit) return explicit

  const ref = typeof input.referrer === 'string' ? input.referrer.trim().slice(0, 2048) : ''
  if (!ref) return 'direct'
  if (SOCIAL_APP.test(ref)) return 'share'
  const url = parseUrl(ref)
  if (!url) return 'direct'
  const host = url.hostname.toLowerCase().replace(/^www\./, '')
  const self = (input.selfHosts || []).map((h) => h.toLowerCase().replace(/^www\./, ''))
  if (self.includes(host)) return sourceFromTikemPath(url.pathname, url.search)
  if (SEARCH_HOSTS.test(host)) return 'search'
  if (SOCIAL_HOSTS.test(host)) return 'share'
  // Another website (a blog, a link page): "direct or other".
  return 'direct'
}
