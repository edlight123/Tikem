// Event Discovery Page
// Optimized with data layer caching and efficient queries
export const dynamic = 'force-dynamic'

import { Suspense } from 'react'
import type { Metadata } from 'next'
import { cookies } from 'next/headers'
import { COUNTRY_COOKIE, normalizeCountry } from '@/lib/home/country'
import { getCurrentUser } from '@/lib/auth'
import Navbar from '@/components/Navbar'
import MobileNavWrapper from '@/components/MobileNavWrapper'
import { isAdmin } from '@/lib/admin'
import { isDemoMode, DEMO_EVENTS } from '@/lib/demo'
import { parseFiltersFromURL } from '@/lib/filters/utils'
import { applyFiltersAndSort } from '@/lib/filters/apply'
import { DiscoverFilterManager } from '@/components/DiscoverFilterManager'
import { DiscoverPageContent } from '@/components/discover/DiscoverPageContent'
import { DiscoverFilterBarSkeleton, DiscoverContentSkeleton } from '@/components/discover/DiscoverSkeleton'
import { LocationBannerWrapper } from '@/components/LocationBannerWrapper'
import { 
  getFeaturedEvents, 
  getUpcomingEvents, 
  filterFreeEvents, 
  filterEventsByPrice, 
  filterOnlineEvents,
  filterEventsByLocation,
  filterEventsByCountry,
  sortEventsDefault,
  sortEventsByDate
} from '@/lib/discover/helpers'
import { getDiscoverEvents } from '@/lib/data/events'
import { filterBlockedEvents, getBlockedOrganizerIds } from '@/lib/moderation/blocks'
import { getUserProfileAdmin } from '@/lib/firestore/user-profile-admin'
import { eventMatchesNationalDay, nationalDayText, resolveNationalDays } from '@/lib/nationalDays'
import { getNationalDayConfig } from '@/lib/nationalDaysServer'
import { resolveServerLanguage, tServer } from '@/lib/serverT'
import { eventHasEnded } from '@/lib/home/feed'
import Link from 'next/link'
import { BadgeCheck, Building2 } from 'lucide-react'
import { searchOrganizers, type OrganizerHit } from '@/lib/search/organizers-server'

// Revalidate every 30 seconds for discover page (frequently updated)
export const revalidate = 30

export const metadata: Metadata = {
  title: 'Discover events | Tikèm',
  description: 'Find concerts, parties, festivals and culture in Haiti and across the diaspora, and get your tickets on Tikèm.',
  alternates: { canonical: '/discover' },
}

export default async function DiscoverPage({
  searchParams,
}: {
  searchParams: Promise<{ [key: string]: string | string[] | undefined }>
}) {
  const params = await searchParams

  // Parse filters from URL
  const urlParams = new URLSearchParams()
  Object.entries(params).forEach(([key, value]) => {
    if (value) {
      if (Array.isArray(value)) {
        value.forEach(v => urlParams.append(key, v))
      } else {
        urlParams.set(key, String(value))
      }
    }
  })
  const filters = parseFiltersFromURL(urlParams)
  const dayParam = typeof params.day === 'string' ? params.day : ''

  // Nothing below waits on anything it doesn't need: the feed, the national
  // day config, the language and the cookies start with the viewer's read,
  // and the viewer's blocks start alongside their profile.
  // Use optimized data layer with 30s caching.
  const eventsPromise: Promise<any[]> = isDemoMode() ? Promise.resolve(DEMO_EVENTS as any[]) : getDiscoverEvents(filters, 200)
  const nationalDayConfigPromise = dayParam ? getNationalDayConfig() : Promise.resolve(null)
  const langPromise = resolveServerLanguage()
  const cookiesPromise = cookies()
  eventsPromise.catch(() => {})
  nationalDayConfigPromise.catch(() => {})

  const user = await getCurrentUser()
  const blockedPromise = getBlockedOrganizerIds(user?.id)
  blockedPromise.catch(() => {})

  // Get user's default country for prioritization
  let userCountry = 'HT' // Default to Haiti
  let userCity = ''
  if (user?.id) {
    try {
      const profile = await getUserProfileAdmin(user.id)
      userCountry = profile?.defaultCountry || 'HT'
      userCity = profile?.defaultCity || ''
    } catch (error) {
      console.error('Failed to fetch user profile:', error)
    }
  }

  // The homepage's country scope reaches here too: an explicit ?country=
  // (its links carry one), else the saved "Change country" choice, else the
  // profile's. `?country=abroad` is the homepage's "Haitian events abroad"
  // door: every country except Haiti.
  const countryParam = typeof params.country === 'string' ? params.country : ''
  const showAbroad = countryParam.toLowerCase() === 'abroad'
  const chosenCountry =
    normalizeCountry(countryParam) || normalizeCountry((await cookiesPromise).get(COUNTRY_COOKIE)?.value)
  if (chosenCountry) userCountry = chosenCountry

  // Organizers this viewer blocked never reach their feed (App Store 1.2).
  const allEvents = filterBlockedEvents(await eventsPromise, await blockedPromise)

  // Apply filters and sort
  let filteredEvents = applyFiltersAndSort(allEvents, filters)

  // ?day=vertieres: the events organizers tagged for a national day (the
  // homepage banner's "See events"). An unknown or disabled key filters
  // nothing, so a stale link still lands on the normal feed.
  const nationalDay = dayParam
    ? resolveNationalDays(await nationalDayConfigPromise).find((d) => d.key === dayParam) ?? null
    : null
  if (nationalDay) {
    filteredEvents = filteredEvents.filter((e: any) => eventMatchesNationalDay(e, nationalDay))
  }
  const serverLang = await langPromise
  const nationalDayTitle = nationalDay ? nationalDayText(nationalDay, serverLang).title : ''
  const pageHeading = tServer(serverLang, 'nav.discover', 'Discover')

  // Filter out ended events: the same rule the homepage applies (its end, or
  // start plus the default run when no end is stored). This used to keep any
  // event that started within the last week, so a one-night event from two
  // days ago still led the For You feed.
  const nowMs = Date.now()
  const notDefinitelyEnded = (event: any) => !eventHasEnded(event, nowMs)

  filteredEvents = filteredEvents.filter(notDefinitelyEnded)
  
  // Search, and the country rule it is allowed to break.
  //
  // Two defects lived here, both reproduced on production before this change:
  //
  // 1. The matcher only lowercased, so it never folded accents. `?search=foj`
  //    returned "No events found" while `?search=FÒJ` found FÒJ 2026, and
  //    `siwel` missed SIWÈL. On a phone nobody reaches for È or Ò, and this
  //    catalogue is named in Kreyòl and French — so folding is not a nicety.
  //
  // 2. The STRICT country filter ran BEFORE the search, so a typed query could
  //    never leave the visitor's default country (HT for anyone signed out).
  //    The autosuggest, which does not country-filter, offered "MTL KOMPA" for
  //    the query `mtl`; pressing the keyboard's search key then said "No events
  //    found". A typed query is an explicit intent, so it now searches every
  //    country and the country restriction applies only to the unfiltered feed.
  //    That alone makes the owner's `mtl` land on MTL KOMPA — no alias table.
  const searchQuery = typeof params.search === 'string' ? params.search.trim() : ''

  /** Lowercase and strip diacritics, so "siwel" reaches "SIWÈL". */
  const fold = (value: unknown) =>
    String(value ?? '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()

  // Organizers the query names (lib/search/organizers-server, ported from
  // Tikra): listed above the results, and the upcoming events of the strong
  // matches join them although no event's own words say so.
  const blockedIds = await blockedPromise
  const organizerSearch = searchQuery
    ? await searchOrganizers(searchQuery, { limit: 6, exclude: blockedIds }).catch((e) => {
        console.warn('[discover] organizer search failed', (e as Error)?.message)
        return null
      })
    : null
  const organizerHits: OrganizerHit[] = organizerSearch?.organizers || []

  if (searchQuery) {
    const query = fold(searchQuery)
    const mergeIds = new Set(organizerSearch?.merge || [])
    filteredEvents = filteredEvents.filter(event =>
      mergeIds.has(String(event.organizer_id || '')) ||
      fold(event.title).includes(query) ||
      fold(event.description).includes(query) ||
      fold(event.venue_name).includes(query) ||
      fold(event.city).includes(query) ||
      fold(event.commune).includes(query) ||
      fold(event.category).includes(query) ||
      fold(Array.isArray(event.tags) ? event.tags.join(' ') : '').includes(query)
    )
  } else {
    // No query: the feed stays local. Events with no country are Haitian, as before.
    filteredEvents = filteredEvents.filter(e =>
      showAbroad ? (e.country || 'HT') !== 'HT' : (e.country || 'HT') === userCountry
    )
  }

  // Apply sorting rules
  if (filters.sortBy === 'date') {
    filteredEvents = sortEventsByDate(filteredEvents)
  } else {
    filteredEvents = sortEventsDefault(filteredEvents)
  }
  
  // Organize into sections
  const featuredEvents = getFeaturedEvents(filteredEvents, 6)
  const upcomingEvents = getUpcomingEvents(filteredEvents, 8)
  const freeEvents = filterFreeEvents(filteredEvents)
  const budgetEvents = filterEventsByPrice(filteredEvents, 500)
  const onlineEvents = filterOnlineEvents(filteredEvents)
  
  // Events from user's country (prioritized)
  const countryEvents = filterEventsByCountry(filteredEvents, userCountry)
  
  // Near you events (specific city + commune)
  const nearYouEvents = filters.city 
    ? filterEventsByLocation(allEvents, filters.city, filters.commune).filter(notDefinitelyEnded)
    : []

  const hasActiveFilters: boolean = !!nationalDay ||
                          filters.date !== 'any' || 
                          filters.city !== '' || 
                          filters.categories.length > 0 || 
                          filters.price !== 'any' || 
                          filters.eventType !== 'all' ||
                          !!filters.stepFree ||
                          !!filters.amenities?.length ||
                          !!filters.language ||
                          (!!searchQuery && searchQuery.trim() !== '')

  // Serialize all event data before passing to client component
  const serializeData = (obj: any): any => {
    if (!obj || typeof obj !== 'object') return obj
    if (obj.toDate && typeof obj.toDate === 'function') return obj.toDate().toISOString()
    if (Array.isArray(obj)) return obj.map(serializeData)
    
    const serialized: any = {}
    for (const key in obj) {
      if (obj.hasOwnProperty(key)) {
        serialized[key] = serializeData(obj[key])
      }
    }
    return serialized
  }

  const serializedFeaturedEvents = serializeData(featuredEvents)
  const serializedUpcomingEvents = serializeData(upcomingEvents)
  const serializedCountryEvents = serializeData(countryEvents)
  const serializedNearYouEvents = serializeData(nearYouEvents)
  const serializedBudgetEvents = serializeData(budgetEvents)
  const serializedOnlineEvents = serializeData(onlineEvents)
  const serializedFilteredEvents = serializeData(filteredEvents)

  return (
    <div className="surface-dark min-h-screen pb-mobile-nav">
      {/* flush: the sticky filter header below supplies the header band's one
          bottom rule, so the navbar doesn't draw its own. */}
      <Navbar user={user} isAdmin={isAdmin(((user as any)?.email_verified) ? user?.email : null)} flush />
      
      {/* Location Detection Banner */}
      <LocationBannerWrapper 
        userId={user?.id}
        currentCountry={userCountry}
        currentCity={userCity}
      />

      {/* Top Bar with Filter Manager (includes ActiveFiltersRow) */}
      <Suspense fallback={<DiscoverFilterBarSkeleton />}>
        <DiscoverFilterManager userCountry={userCountry} />
      </Suspense>

      {/* Main Content */}
      <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 sm:py-8">
        {nationalDay ? (
          // The national day this list is for, named in the editorial voice.
          <h1 className="mb-6 font-display lowercase italic !text-[clamp(28px,4.4vw,44px)] !leading-[1.02] text-fg">
            {nationalDayTitle}
          </h1>
        ) : (
          // The feed's design has no visible title (the filter bar is the
          // header), but the page still needs one heading for screen readers
          // and outline-based navigation.
          <h1 className="sr-only">{pageHeading}</h1>
        )}
        {organizerHits.length > 0 && (
          <OrganizerResults
            organizers={organizerHits}
            title={tServer(serverLang, 'organizerSearch.title', 'Organizers')}
            countLabel={(n) =>
              n === 1
                ? tServer(serverLang, 'organizerSearch.upcomingOne', '1 upcoming event')
                : n > 1
                  ? tServer(serverLang, 'organizerSearch.upcomingMany', '{{count}} upcoming events').replace('{{count}}', String(n))
                  : tServer(serverLang, 'organizerSearch.noUpcoming', 'No upcoming events')
            }
            verifiedLabel={tServer(serverLang, 'organizerSearch.verified', 'Verified')}
          />
        )}
        <Suspense fallback={<DiscoverContentSkeleton />}>
          <DiscoverPageContent
            hasActiveFilters={hasActiveFilters}
            featuredEvents={serializedFeaturedEvents}
            upcomingEvents={serializedUpcomingEvents}
            countryEvents={serializedCountryEvents}
            nearYouEvents={serializedNearYouEvents}
            budgetEvents={serializedBudgetEvents}
            onlineEvents={serializedOnlineEvents}
            filteredEvents={serializedFilteredEvents}
            city={filters.city}
            commune={filters.commune}
            userCountry={userCountry}
            userId={user?.id}
          />
        </Suspense>
      </div>

      <MobileNavWrapper user={user} isAdmin={isAdmin(((user as any)?.email_verified) ? user?.email : null)} />
    </div>
  )
}

/** Organizers that match a search, above the events: avatar, name, upcoming count, verified. */
function OrganizerResults({
  organizers,
  title,
  countLabel,
  verifiedLabel,
}: {
  organizers: OrganizerHit[]
  title: string
  countLabel: (n: number) => string
  verifiedLabel: string
}) {
  return (
    <section aria-label={title} className="mb-8">
      <h2 className="mb-3 font-display lowercase italic !text-section !leading-snug text-fg">{title}</h2>
      <ul className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {organizers.map((o) => (
          <li key={o.id}>
            <Link href={o.href} className="flex items-center gap-3 rounded bg-surface px-4 py-3 transition-colors hover:bg-surface-raised">
              {o.avatar ? (
                // eslint-disable-next-line @next/next/no-img-element
                <img src={o.avatar} alt="" width={36} height={36} loading="lazy" className="h-9 w-9 flex-none rounded-full bg-surface-raised object-cover" />
              ) : (
                <span className="grid h-9 w-9 flex-none place-items-center rounded-full bg-surface-raised text-fg-muted">
                  <Building2 className="h-4 w-4" strokeWidth={1.75} aria-hidden />
                </span>
              )}
              <span className="min-w-0">
                <span className="flex items-center gap-1">
                  <span className="truncate text-body font-semibold text-fg">{o.name}</span>
                  {o.verified && <BadgeCheck className="h-4 w-4 flex-none text-brand-400" strokeWidth={1.75} role="img" aria-label={verifiedLabel} />}
                </span>
                <span className="block truncate text-meta text-fg-muted">{countLabel(o.upcoming_count)}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  )
}
