/**
 * The homepage feed: every section's data, derived from ONE list of upcoming
 * events the server already fetched (getDiscoverEvents). Pure and clock-
 * injected so each rule here is testable without Firestore.
 *
 * Standing rule for this file: nothing is invented. Every count, "going",
 * "selling fast" and "tickets left" is computed from stored numbers, and a
 * section with nothing true to say returns empty so the page can hide it.
 * Production carries a few dozen events, so the empty paths are the common
 * ones, not the edge cases.
 */

import { seriesKey } from '@/lib/events/series'
import { CULTURAL_CATEGORIES } from '@/lib/categories'
import { LOCATION_CONFIG, normalizeEventCategory } from '@/lib/filters/config'
import { stripRichText } from '@/lib/richText'

/* -------------------------------------------------------------------------- */
/*  The serializable event the homepage sections share                        */
/* -------------------------------------------------------------------------- */

export interface HomeEvent {
  id: string
  title: string
  /** First sentence of the description, when it is short enough to be a line. */
  blurb: string
  category: string
  venue_name: string
  city: string
  country: string
  /** The event's own IANA zone when it stored one (eventZone falls back to city, then country). */
  timezone?: string
  start_datetime: string
  end_datetime: string | null
  banner_image_url: string | null
  // Pricing signals, for getEventPriceLabel (the buyer-pricing display).
  ticket_price: number | null
  currency: string | null
  is_rsvp?: boolean
  has_paid_tiers?: boolean
  fee_incidence?: string | null
  tickets_sold: number
  total_tickets: number
  featured: boolean
  /** A sample listing (lib/home/feed isTemplateEvent): never the hero. */
  template: boolean
  lineup: string[]
  /**
   * The poster was drawn from a template (lib/posters), so its art already
   * carries the title, date, venue and lineup. The hero then captions it
   * small instead of setting the same facts again in display type.
   */
  posterHasText: boolean
  /** The organizer's flyer description (lib/posterAlt.ts), when written. */
  poster_alt?: string
  /** Recurring occurrences share it (lib/events/series). */
  series_id?: string
  /** The owner; series only merge within one organizer (lib/events/series). */
  organizer_id?: string
  /** Other dates of this series hidden behind this card (collapseSeries). */
  more_dates?: number
  /** The occasion it is tagged for (lib/occasions), for Home's occasion row. */
  occasion?: string
  /** The national day it is tagged for (lib/nationalDays eventTag). */
  national_day?: string
}

const str = (v: unknown) => (typeof v === 'string' ? v : v == null ? '' : String(v))
const num = (v: unknown) => {
  const n = Number(v)
  return Number.isFinite(n) ? n : 0
}

function toIso(v: any): string | null {
  if (!v) return null
  if (typeof v?.toDate === 'function') return v.toDate().toISOString()
  if (typeof v?.seconds === 'number') return new Date(v.seconds * 1000).toISOString()
  const d = new Date(v)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/**
 * A template (sample) listing: the free events scripts/seed-free-template-
 * events.mjs seeds so a new organizer sees what a listing looks like. They
 * stay browsable, but a sample must never be the page's headline. Read off
 * the stored flags (the seeder's `tags: ['template']` and its seed_batch),
 * never the description text; `is_template` is the shaped field the discover
 * read passes through.
 */
export function isTemplateEvent(e: any): boolean {
  if (e?.is_template === true || e?.template === true) return true
  if (Array.isArray(e?.tags) && e.tags.some((t: unknown) => str(t).toLowerCase() === 'template')) return true
  return str(e?.seed_batch).startsWith('free-templates')
}

/**
 * The identity of a picture, for "no image twice on the page": the URL
 * without its query, so one photo requested at two sizes (or a storage URL
 * with a fresh token) still counts once.
 */
export function imageKey(url: string | null | undefined): string {
  return str(url).split('?')[0].trim()
}

/** The first sentence of a description, or '' when there is no short one. */
export function blurbFrom(description: unknown): string {
  // The homepage sets no em dashes (owner rule), organizer copy included:
  // one becomes the comma it almost always stands for.
  const text = stripRichText(str(description))
    .replace(/\s+/g, ' ')
    .replace(/\s*—\s*/g, ', ')
    .trim()
  if (!text) return ''
  const first = (text.match(/^.+?[.!?](\s|$)/)?.[0] || text).trim()
  return first.length <= 140 ? first : ''
}

export function toHomeEvent(e: any): HomeEvent | null {
  const start = toIso(e?.start_datetime)
  if (!e?.id || !start) return null
  const lineup = Array.isArray(e?.guestlist)
    ? (e.guestlist as any[])
        .map((g) => (typeof g === 'string' ? g : str(g?.name)).trim())
        .filter(Boolean)
    : []
  return {
    id: str(e.id),
    title: str(e.title).trim(),
    blurb: blurbFrom(e.description),
    category: str(e.category),
    venue_name: str(e.venue_name).trim(),
    city: str(e.city).trim(),
    country: str(e.country) || 'HT',
    ...(validZone(typeof e.timezone === 'string' ? e.timezone : null) ? { timezone: String(e.timezone) } : {}),
    start_datetime: start,
    end_datetime: toIso(e.end_datetime),
    banner_image_url: e.banner_image_url ? str(e.banner_image_url) : null,
    ticket_price: e.ticket_price ?? null,
    currency: e.currency ?? null,
    is_rsvp: e.is_rsvp ?? undefined,
    has_paid_tiers: e.has_paid_tiers ?? undefined,
    fee_incidence: e.fee_incidence ?? null,
    tickets_sold: Math.max(0, num(e.tickets_sold)),
    total_tickets: Math.max(0, num(e.total_tickets)),
    featured: e.featured === true || e.is_featured === true,
    template: isTemplateEvent(e),
    lineup,
    posterHasText: Boolean(e.poster_template && typeof e.poster_template === 'object'),
    poster_alt: typeof e.poster_alt === 'string' && e.poster_alt.trim() ? e.poster_alt : undefined,
    series_id: e.series_id ? str(e.series_id) : undefined,
    organizer_id: e.organizer_id ? str(e.organizer_id) : undefined,
    occasion: typeof e.occasion === 'string' ? e.occasion : undefined,
    national_day: typeof e.national_day === 'string' ? e.national_day : undefined,
  }
}

/* -------------------------------------------------------------------------- */
/*  Time                                                                       */
/* -------------------------------------------------------------------------- */

/**
 * The clocks. An event's own time prints in the EVENT's zone (eventZone below),
 * like the event page and the discover cards, so a 10 PM show in
 * Port-au-Prince reads 10 PM for every reader. The homepage's calendar (which
 * day, this week) runs in the browsed market's zone (zoneFor), never the
 * visitor's IP zone, which shifted times for readers abroad.
 */
const ZONE_BY_COUNTRY: Record<string, string> = {
  HT: 'America/Port-au-Prince',
  US: 'America/New_York',
  CA: 'America/Toronto',
  FR: 'Europe/Paris',
  DO: 'America/Santo_Domingo',
}
export const DEFAULT_ZONE = ZONE_BY_COUNTRY.HT

/** A usable IANA zone, or null for junk / missing input. */
export function validZone(zone?: string | null): string | null {
  if (!zone) return null
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone })
    return zone
  } catch {
    return null
  }
}

export function zoneFor(country?: string | null): string {
  return ZONE_BY_COUNTRY[str(country).toUpperCase()] || DEFAULT_ZONE
}

/**
 * Cities whose zone differs from their country's default above. Only the
 * cities the location config knows; anything else falls back to the country.
 */
const ZONE_BY_CITY: Record<string, string> = {
  'los angeles': 'America/Los_Angeles',
  houston: 'America/Chicago',
  chicago: 'America/Chicago',
  vancouver: 'America/Vancouver',
  calgary: 'America/Edmonton',
}

/**
 * The zone an EVENT happens in: its stored `timezone` when it has a valid
 * one, else its city's, else its country's. The event page and the discover
 * cards print times in this zone, so a 10 PM show in Port-au-Prince reads
 * 10 PM for every reader, and the server render matches hydration (a
 * runtime-zone format printed UTC on the server and the reader's zone in the
 * browser: React #418 on every event page).
 */
export function eventZone(e: { timezone?: unknown; city?: unknown; country?: unknown } | null | undefined): string {
  const stored = validZone(typeof e?.timezone === 'string' ? e.timezone : null)
  if (stored) return stored
  const byCity = ZONE_BY_CITY[fold(stripRegion(str(e?.city)))]
  return byCity || zoneFor(str(e?.country) || 'HT')
}

/**
 * Whether an event is over: its end when it has one, else its start plus
 * DEFAULT_RUN_MS. One rule for the homepage and /discover, so an event can't
 * be gone from one and still listed on the other.
 */
export function eventHasEnded(
  e: { start_datetime?: unknown; end_datetime?: unknown },
  now: number
): boolean {
  const end = e?.end_datetime ? new Date(e.end_datetime as any).getTime() : NaN
  if (Number.isFinite(end)) return end <= now
  const start = e?.start_datetime ? new Date(e.start_datetime as any).getTime() : NaN
  if (Number.isFinite(start)) return start + DEFAULT_RUN_MS <= now
  return false
}

/** 'YYYY-MM-DD' of an instant on a zone's calendar. */
export function dayKey(at: Date | number | string, zone: string): string {
  const d = new Date(at)
  // en-CA formats as YYYY-MM-DD.
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: zone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d)
}

/** The day key `n` calendar days after `key` (DST-proof: pure date math). */
export function addDays(key: string, n: number): string {
  const [y, m, d] = key.split('-').map(Number)
  const t = new Date(Date.UTC(y, m - 1, d + n))
  return t.toISOString().slice(0, 10)
}

const startMs = (e: HomeEvent) => new Date(e.start_datetime).getTime()

/** How long an event with no stored end is assumed to run. */
const DEFAULT_RUN_MS = 3 * 3_600_000 // owner, 2026-11-28: same 3 h as the app

export function isLiveNow(e: HomeEvent, now: number): boolean {
  const start = startMs(e)
  if (!(start <= now)) return false
  const end = e.end_datetime ? new Date(e.end_datetime).getTime() : start + DEFAULT_RUN_MS
  return now < end
}

export function hasEnded(e: HomeEvent, now: number): boolean {
  const start = startMs(e)
  const end = e.end_datetime ? new Date(e.end_datetime).getTime() : start + DEFAULT_RUN_MS
  return end <= now
}

/* -------------------------------------------------------------------------- */
/*  Cities                                                                     */
/* -------------------------------------------------------------------------- */

/** Lowercase, accent-folded: "Montréal" and "Montreal" are one city. */
export const fold = (v: unknown) =>
  str(v)
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .trim()

/** "Miami, FL" → "Miami": the config's US/CA keys carry a state suffix. */
const stripRegion = (city: string) => city.replace(/,\s*[A-Z]{2}$/, '').trim()

/**
 * The metro an event belongs to: subdivisions roll up to their parent city
 * (Pétion-Ville → Port-au-Prince), the same grouping the discover city filter
 * already applies, so a city chosen here lands on the same events there.
 */
export function metroOf(city: string, country: string): string {
  const cities = LOCATION_CONFIG[country]?.cities || {}
  const folded = fold(stripRegion(city))
  for (const [name, cfg] of Object.entries(cities)) {
    // Same city: keep the stored spelling — it carries the accents the
    // config's ASCII keys drop ("Montréal", not "Montreal, QC").
    if (fold(stripRegion(name)) === folded) return stripRegion(city)
    if ((cfg.subdivisions || []).some((s) => fold(s) === folded)) return stripRegion(name)
  }
  return stripRegion(city)
}

export interface HomeCity {
  /** Display spelling, also the ?city= value. */
  name: string
  /** Folded match key. */
  key: string
  country: string
  count: number
}

/**
 * Only cities that actually have upcoming events, busiest first. The spelling
 * shown is the one the config uses when it knows the city (accents included),
 * otherwise the most accented stored spelling.
 */
export function buildCityIndex(events: HomeEvent[]): HomeCity[] {
  const byKey = new Map<string, HomeCity>()
  for (const e of events) {
    if (!e.city) continue
    const metro = metroOf(e.city, e.country)
    const key = fold(metro)
    const existing = byKey.get(key)
    if (existing) {
      existing.count += 1
      // Prefer the spelling that carries diacritics ("Montréal" over "Montreal").
      if (metro.normalize('NFD').length > existing.name.normalize('NFD').length) existing.name = metro
    } else {
      byKey.set(key, { name: metro, key, country: e.country, count: 1 })
    }
  }
  return Array.from(byKey.values()).sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
}

export function inCity(e: HomeEvent, cityKey: string | null): boolean {
  if (!cityKey) return true
  return fold(metroOf(e.city, e.country)) === cityKey
}

/**
 * Which city the page opens on. An explicit ?city= wins ('all' means all);
 * otherwise the visitor's saved city, then the city their connection is in —
 * each only if it actually has events, so detection never lands a visitor on
 * an empty page.
 */
export function resolveActiveCity(
  cities: HomeCity[],
  param: string | undefined,
  ...fallbacks: (string | null | undefined)[]
): HomeCity | null {
  const find = (raw?: string | null) => {
    if (!raw) return null
    const key = fold(stripRegion(raw))
    return cities.find((c) => c.key === key) || null
  }
  if (param) return fold(param) === 'all' ? null : find(param)
  for (const f of fallbacks) {
    const hit = find(f)
    if (hit) return hit
  }
  return null
}

/* -------------------------------------------------------------------------- */
/*  Live ticker                                                                */
/* -------------------------------------------------------------------------- */

export type TickerSignal =
  | { kind: 'live'; eventId: string; title: string; city: string }
  | { kind: 'left'; eventId: string; title: string; city: string; n: number }
  | { kind: 'selling_fast'; eventId: string; title: string; city: string }
  | { kind: 'going'; eventId: string; title: string; city: string; n: number }

/** A "going" count reads as momentum only past this; below it, it reads as empty. */
export const GOING_MIN = 10
/** Share of capacity sold before "selling fast" is true. */
export const SELLING_FAST_SHARE = 0.7
/** "N tickets left" only when the remainder is genuinely low, in count AND share. */
export const LOW_LEFT_MAX = 25
export const LOW_LEFT_SHARE = 0.15
/** Signals are about what's near: nothing more than this far out. */
const TICKER_HORIZON_MS = 30 * 86_400_000

/**
 * One signal per event — the strongest true one — live first, then scarcity,
 * then momentum. Sold-out events say nothing (there's nothing to act on).
 */
export function buildTickerSignals(events: HomeEvent[], now: number, max = 12): TickerSignal[] {
  const out: { s: TickerSignal; rank: number; start: number }[] = []
  for (const e of events) {
    const start = startMs(e)
    const base = { eventId: e.id, title: e.title, city: metroOf(e.city, e.country) }
    if (isLiveNow(e, now)) {
      out.push({ s: { kind: 'live', ...base }, rank: 0, start })
      continue
    }
    if (start <= now || start - now > TICKER_HORIZON_MS) continue
    const total = e.total_tickets
    const sold = e.tickets_sold
    const remaining = total - sold
    if (total > 0 && remaining <= 0) continue
    if (total > 0 && remaining <= LOW_LEFT_MAX && remaining / total <= LOW_LEFT_SHARE) {
      out.push({ s: { kind: 'left', ...base, n: remaining }, rank: 1, start })
    } else if (total > 0 && sold / total >= SELLING_FAST_SHARE) {
      out.push({ s: { kind: 'selling_fast', ...base }, rank: 2, start })
    } else if (sold >= GOING_MIN) {
      out.push({ s: { kind: 'going', ...base, n: sold }, rank: 3, start })
    }
  }
  return out
    .sort((a, b) => a.rank - b.rank || a.start - b.start)
    .slice(0, max)
    .map((x) => x.s)
}

/* -------------------------------------------------------------------------- */
/*  Featured hero                                                              */
/* -------------------------------------------------------------------------- */

/**
 * Up to `n` hero slides: the admin's featured picks first, then every other
 * upcoming event, soonest first in both. Artwork is required (the hero is the
 * poster) and template listings never qualify: a sample event as the
 * headline reads as a site with nothing on.
 */
export function pickHeroEvents(events: HomeEvent[], now: number, n = 5): HomeEvent[] {
  const pool = events
    .filter((e) => e.banner_image_url && !e.template && !hasEnded(e, now))
    .sort((a, b) => Number(b.featured) - Number(a.featured) || startMs(a) - startMs(b))
  // One poster, one slide: two listings sharing a photo would show it twice.
  const seen = new Set<string>()
  return pool
    .filter((e) => {
      const key = imageKey(e.banner_image_url)
      if (seen.has(key)) return false
      seen.add(key)
      return true
    })
    .slice(0, n)
}

/* -------------------------------------------------------------------------- */
/*  This week                                                                  */
/* -------------------------------------------------------------------------- */

export interface WeekDay {
  /** 'YYYY-MM-DD' on the reader's calendar. */
  date: string
  isToday: boolean
  count: number
  top: { id: string; title: string; banner_image_url: string } | null
}

/**
 * Seven days from today, on the reader's calendar. `used` holds the images
 * already on the page: a day's poster prefers one that is not, and the
 * chosen one is added to it.
 */
export function buildWeek(
  events: HomeEvent[],
  now: number,
  zone: string,
  used: Set<string> = new Set()
): WeekDay[] {
  const today = dayKey(now, zone)
  const days: WeekDay[] = Array.from({ length: 7 }, (_, i) => ({
    date: addDays(today, i),
    isToday: i === 0,
    count: 0,
    top: null,
  }))
  const index = new Map(days.map((d) => [d.date, d]))
  const art = new Map<string, HomeEvent[]>()
  const daySeries = new Map<string, Set<string>>()
  for (const e of events) {
    if (hasEnded(e, now)) continue
    // The event's own calendar day, the day its card prints: a Friday 10 PM
    // show in Los Angeles is a Friday event, even on a New York calendar.
    const day = index.get(dayKey(e.start_datetime, eventZone(e)))
    if (!day) continue
    day.count += 1
    daySeries.set(day.date, (daySeries.get(day.date) || new Set()).add(seriesKey(e)))
    if (!e.banner_image_url) continue
    art.set(day.date, [...(art.get(day.date) || []), e])
  }
  // Series already on a day of this strip: a daily party used to take
  // Today, Mon and Tue with the same poster while those days had others.
  const shownSeries = new Set<string>()
  for (const d of days) {
    // A day whose only events repeat a series an earlier day already shows
    // goes dark: the strip lists the series once, not Today, Mon and Tue.
    const keys = daySeries.get(d.date)
    if (keys && [...keys].every((k) => shownSeries.has(k))) {
      d.count = 0
      continue
    }
    // The biggest event, featured breaking ties; a poster not yet on the
    // page wins, then any event of a series the strip doesn't show yet, and
    // only then a repeat, so a day never goes blank for it.
    const ranked = (art.get(d.date) || []).sort(
      (a, b) => b.tickets_sold - a.tickets_sold || Number(b.featured) - Number(a.featured)
    )
    const e =
      ranked.find((x) => !used.has(imageKey(x.banner_image_url)) && !shownSeries.has(seriesKey(x))) ||
      ranked.find((x) => !shownSeries.has(seriesKey(x))) ||
      ranked[0]
    if (!e) continue
    shownSeries.add(seriesKey(e))
    used.add(imageKey(e.banner_image_url))
    d.top = { id: e.id, title: e.title, banner_image_url: e.banner_image_url as string }
  }
  return days
}

/* -------------------------------------------------------------------------- */
/*  Worlds                                                                     */
/* -------------------------------------------------------------------------- */

export interface HomeWorld {
  key: string
  label: string
  /** Canonical categories, for the discover link. */
  categories: string[]
  count: number
  poster: { id: string; title: string; banner_image_url: string } | null
}

/**
 * The eight Kreyòl worlds in their canonical order, each with its real count.
 * A world's tile shows a poster not already on the page (`used`, which gains
 * each one chosen); when every poster it has is taken, the tile has none
 * rather than repeating a picture.
 */
export function buildWorlds(events: HomeEvent[], used: Set<string> = new Set()): HomeWorld[] {
  return CULTURAL_CATEGORIES.map((w) => {
    const mine = events.filter((e) => w.categories.includes(normalizeEventCategory(e.category)))
    const art = mine
      .filter((e) => e.banner_image_url && !used.has(imageKey(e.banner_image_url)))
      .sort((a, b) => b.tickets_sold - a.tickets_sold || startMs(a) - startMs(b))[0]
    if (art) used.add(imageKey(art.banner_image_url))
    return {
      key: w.key,
      label: w.label,
      categories: w.categories,
      count: mine.length,
      poster: art ? { id: art.id, title: art.title, banner_image_url: art.banner_image_url as string } : null,
    }
  })
}

/* -------------------------------------------------------------------------- */
/*  Starting soon                                                              */
/* -------------------------------------------------------------------------- */

export const STARTING_SOON_MS = 48 * 3_600_000

export function startingSoon(events: HomeEvent[], now: number, max = 3): HomeEvent[] {
  return events
    .filter((e) => {
      const s = startMs(e)
      return s > now && s - now <= STARTING_SOON_MS
    })
    .sort((a, b) => startMs(a) - startMs(b))
    .slice(0, max)
}
