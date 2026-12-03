/**
 * Organizer insights from the per-day view counters (lib/events/views.ts).
 *
 * Pure: the server loads the documents, this turns them into what the web
 * analytics page and the app's analytics screen draw, so both show the same
 * numbers and the same one-line takeaway. Days are 'YYYY-MM-DD' keys in the
 * event's own time zone.
 */
import { VIEW_SOURCES, type ViewSource } from '@/lib/events/view-source'

export const INSIGHT_RANGE_DAYS = 30

export interface DayDoc {
  /** Unique viewers that day (the original field). */
  count?: unknown
  /** Every counted open, repeats included (newer docs only). */
  views?: unknown
  sources?: Record<string, unknown> | null
}

export interface DayPoint {
  day: string
  views: number
  unique: number
}

export type TakeawayKey = 'none' | 'trend_up' | 'trend_down' | 'source_day' | 'best_day'

export interface ViewInsights {
  timezone: string
  today: string
  /** Oldest first, one entry per calendar day, zeros filled. */
  series: DayPoint[]
  totals: { views: number; unique: number }
  todayViews: number
  yesterdayViews: number
  last7: { views: number; unique: number }
  prev7: { views: number; unique: number }
  /** Last 7 days vs the 7 before, in whole percent; null without a base. */
  trendPct: number | null
  /** Unique visitors per source over the range, largest first, zeros dropped. */
  sources: Array<{ source: ViewSource; count: number }>
  bestDay: DayPoint | null
  conversion: { tickets: number; visitors: number; rate: number | null }
  saves: number | null
  newFollowers: number | null
  takeaway: { key: TakeawayKey; params: Record<string, string | number> }
}

function num(v: unknown): number {
  const n = Number(v)
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0
}

/** Page views for a day doc: `views`, or the unique count on docs written before `views` existed. */
export function dayViews(d: DayDoc | null | undefined): number {
  return Math.max(num(d?.views), num(d?.count))
}

/** 'YYYY-MM-DD' shifted by whole days (calendar arithmetic, no time zone). */
export function shiftDay(day: string, delta: number): string {
  const [y, m, d] = day.split('-').map(Number)
  const t = Date.UTC(y, (m || 1) - 1, d || 1) + delta * 86_400_000
  return new Date(t).toISOString().slice(0, 10)
}

/** The `n` day keys ending on `today`, oldest first. */
export function lastDays(today: string, n: number): string[] {
  const out: string[] = []
  for (let i = n - 1; i >= 0; i--) out.push(shiftDay(today, -i))
  return out
}

/** Percent change, or null when there is nothing to compare against. */
export function percentChange(current: number, previous: number): number | null {
  if (previous <= 0) return null
  return Math.round(((current - previous) / previous) * 100)
}

export function buildViewInsights(input: {
  timezone: string
  today: string
  days: Record<string, DayDoc | undefined>
  /** event_view_stats/{id}: all-time `total` (unique) and `views`. */
  root?: { total?: unknown; views?: unknown } | null
  ticketsSold: number
  saves?: number | null
  newFollowers?: number | null
  rangeDays?: number
}): ViewInsights {
  const range = input.rangeDays || INSIGHT_RANGE_DAYS
  const series: DayPoint[] = lastDays(input.today, range).map((day) => {
    const d = input.days[day]
    return { day, views: dayViews(d), unique: num(d?.count) }
  })

  const sumOver = (keys: string[]) =>
    keys.reduce(
      (acc, day) => {
        const d = input.days[day]
        acc.views += dayViews(d)
        acc.unique += num(d?.count)
        return acc
      },
      { views: 0, unique: 0 },
    )
  const last7 = sumOver(lastDays(input.today, 7))
  const prev7 = sumOver(lastDays(shiftDay(input.today, -7), 7))

  const rangeViews = series.reduce((s, p) => s + p.views, 0)
  const rangeUnique = series.reduce((s, p) => s + p.unique, 0)
  // All-time from the root counters; never below what the range itself shows.
  const totalUnique = Math.max(num(input.root?.total), rangeUnique)
  const totalViews = Math.max(num(input.root?.views), totalUnique, rangeViews)

  const sourceCounts = new Map<ViewSource, number>()
  for (const p of series) {
    const src = input.days[p.day]?.sources || {}
    for (const s of VIEW_SOURCES) {
      const n = num((src as Record<string, unknown>)[s])
      if (n) sourceCounts.set(s, (sourceCounts.get(s) || 0) + n)
    }
  }
  // Days counted before sources were recorded have none: those visitors read as "direct and other",
  // so the list adds up to the unique visitors the panel shows.
  const sourced = [...sourceCounts.values()].reduce((a, b) => a + b, 0)
  if (rangeUnique > sourced) sourceCounts.set('direct', (sourceCounts.get('direct') || 0) + (rangeUnique - sourced))
  const sources = Array.from(sourceCounts.entries())
    .map(([source, count]) => ({ source, count }))
    .sort((a, b) => b.count - a.count || VIEW_SOURCES.indexOf(a.source) - VIEW_SOURCES.indexOf(b.source))

  let bestDay: DayPoint | null = null
  for (const p of series) if (p.views > 0 && (!bestDay || p.views > bestDay.views)) bestDay = p

  const tickets = Math.max(0, Math.floor(input.ticketsSold || 0))
  // Visitors since counting began. Tickets sold before then would make the
  // rate meaningless (over 100%), so it is only given when visitors cover them.
  const visitors = totalUnique
  const rate = visitors > 0 && tickets <= visitors ? tickets / visitors : null

  const trendPct = prev7.views >= 10 ? percentChange(last7.views, prev7.views) : null

  return {
    timezone: input.timezone,
    today: input.today,
    series,
    totals: { views: totalViews, unique: totalUnique },
    todayViews: series[series.length - 1]?.views || 0,
    yesterdayViews: series[series.length - 2]?.views || 0,
    last7,
    prev7,
    trendPct,
    sources,
    bestDay,
    conversion: { tickets, visitors, rate },
    saves: input.saves ?? null,
    newFollowers: input.newFollowers ?? null,
    takeaway: pickTakeaway({ rangeViews, trendPct, sources, bestDay }),
  }
}

/**
 * One plain sentence, as a key and its values (the page translates it):
 *   none        no views yet in the range
 *   trend_up    views up 25%+ on the week before (with a real base)
 *   trend_down  views down 25%+
 *   source_day  one source brought 40%+ of visitors: name it and the best day
 *   best_day    otherwise, the best day and its views
 */
export function pickTakeaway(p: {
  rangeViews: number
  trendPct: number | null
  sources: Array<{ source: ViewSource; count: number }>
  bestDay: DayPoint | null
}): ViewInsights['takeaway'] {
  if (p.rangeViews <= 0 || !p.bestDay) return { key: 'none', params: {} }
  if (p.trendPct !== null && p.trendPct >= 25) return { key: 'trend_up', params: { pct: p.trendPct } }
  if (p.trendPct !== null && p.trendPct <= -25) return { key: 'trend_down', params: { pct: Math.abs(p.trendPct) } }
  const sourceTotal = p.sources.reduce((s, x) => s + x.count, 0)
  const top = p.sources[0]
  if (top && sourceTotal > 0 && top.count / sourceTotal >= 0.4) {
    return { key: 'source_day', params: { source: top.source, day: p.bestDay.day } }
  }
  return { key: 'best_day', params: { day: p.bestDay.day, views: p.bestDay.views } }
}

/**
 * The daily summary's numbers for one event: yesterday's views and the change
 * from the day before. Null when yesterday had none (nothing to report).
 */
export function dailySummaryFigures(
  today: string,
  days: Record<string, DayDoc | undefined>,
): { day: string; views: number; delta: number } | null {
  const y = shiftDay(today, -1)
  const views = dayViews(days[y])
  if (views <= 0) return null
  return { day: y, views, delta: views - dayViews(days[shiftDay(today, -2)]) }
}
