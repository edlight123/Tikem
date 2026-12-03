/** @jest-environment node */
import { classifyViewSource, hasTrackingParams, normalizeViewSource, sourceFromTikemPath } from '@/lib/events/view-source'
import {
  buildViewInsights,
  dailySummaryFigures,
  dayViews,
  lastDays,
  percentChange,
  pickTakeaway,
  shiftDay,
} from '@/lib/events/view-insights'
import { viewDayKey } from '@/lib/events/views'

const SELF = ['tikem.co', 'www.tikem.co']

describe('view source buckets', () => {
  it('keeps only known names from the client', () => {
    expect(normalizeViewSource('Share')).toBe('share')
    expect(normalizeViewSource('organizer')).toBe('organizer')
    expect(normalizeViewSource('<script>')).toBeNull()
    expect(normalizeViewSource(7)).toBeNull()
  })

  it('tracking params on the page URL win over everything', () => {
    expect(hasTrackingParams('?t=AbCdEfGh123')).toBe(true)
    expect(hasTrackingParams('ref=DJ_MAX')).toBe(true)
    expect(hasTrackingParams('?utm_source=ig')).toBe(true)
    expect(hasTrackingParams('?lang=fr')).toBe(false)
    expect(classifyViewSource({ search: '?t=AbCdEfGh123', src: 'search', referrer: 'https://www.google.com/' })).toBe('tracking')
  })

  it('takes a valid explicit src (the app knows its previous screen)', () => {
    expect(classifyViewSource({ src: 'organizer' })).toBe('organizer')
    expect(classifyViewSource({ src: 'bogus', referrer: '' })).toBe('direct')
  })

  it('reads the referrer: social and messaging apps, search engines, Tikèm pages', () => {
    expect(classifyViewSource({ referrer: 'https://l.facebook.com/l.php?u=x', selfHosts: SELF })).toBe('share')
    expect(classifyViewSource({ referrer: 'https://www.instagram.com/', selfHosts: SELF })).toBe('share')
    expect(classifyViewSource({ referrer: 'https://t.co/abc', selfHosts: SELF })).toBe('share')
    expect(classifyViewSource({ referrer: 'android-app://com.whatsapp/', selfHosts: SELF })).toBe('share')
    expect(classifyViewSource({ referrer: 'https://www.google.ca/', selfHosts: SELF })).toBe('search')
    expect(classifyViewSource({ referrer: 'https://duckduckgo.com/', selfHosts: SELF })).toBe('search')
    expect(classifyViewSource({ referrer: 'https://tikem.co/', selfHosts: SELF })).toBe('tikem')
    expect(classifyViewSource({ referrer: 'https://tikem.co/discover?q=kompa', selfHosts: SELF })).toBe('search')
    expect(classifyViewSource({ referrer: 'https://www.tikem.co/profile/organizer/abc', selfHosts: SELF })).toBe('organizer')
    expect(classifyViewSource({ referrer: 'https://someblog.example/post', selfHosts: SELF })).toBe('direct')
    expect(classifyViewSource({ referrer: 'not a url', selfHosts: SELF })).toBe('direct')
    expect(classifyViewSource({})).toBe('direct')
  })

  it('maps Tikèm paths', () => {
    expect(sourceFromTikemPath('/search')).toBe('search')
    expect(sourceFromTikemPath('/places/masjid-x')).toBe('tikem')
    expect(sourceFromTikemPath('/events/other')).toBe('tikem')
  })
})

describe('day bucketing', () => {
  it('buckets by the event time zone, not UTC', () => {
    // 03:30 UTC on the 1st is still the 30th in Montréal and already the 1st in Paris.
    const t = new Date('2026-12-01T03:30:00Z')
    expect(viewDayKey(t, 'America/Toronto')).toBe('2026-11-30')
    expect(viewDayKey(t, 'Europe/Paris')).toBe('2026-12-01')
    // Sydney is a day ahead late in the UTC evening.
    expect(viewDayKey(new Date('2026-11-30T20:00:00Z'), 'Australia/Sydney')).toBe('2026-12-01')
  })

  it('shifts calendar days across months, years and DST', () => {
    expect(shiftDay('2026-03-01', -1)).toBe('2026-02-28')
    expect(shiftDay('2026-12-31', 1)).toBe('2027-01-01')
    expect(shiftDay('2026-11-02', -1)).toBe('2026-11-01') // US DST ends Nov 1
    expect(lastDays('2026-11-28', 3)).toEqual(['2026-11-26', '2026-11-27', '2026-11-28'])
  })

  it('reads old day docs (unique count only) as views', () => {
    expect(dayViews({ count: 4 })).toBe(4)
    expect(dayViews({ count: 4, views: 9 })).toBe(9)
    expect(dayViews({ views: 'junk' as any })).toBe(0)
    expect(dayViews(undefined)).toBe(0)
  })
})

describe('buildViewInsights', () => {
  const today = '2026-11-28'

  it('fills 30 days, oldest first, today last', () => {
    const r = buildViewInsights({ timezone: 'America/Toronto', today, days: {}, ticketsSold: 0 })
    expect(r.series).toHaveLength(30)
    expect(r.series[29].day).toBe(today)
    expect(r.series[0].day).toBe('2026-10-30')
    expect(r.takeaway.key).toBe('none')
    expect(r.conversion.rate).toBeNull()
  })

  it('sums totals, last 7 vs prior 7, sources and conversion', () => {
    const days: Record<string, any> = {
      '2026-11-28': { views: 12, count: 10, sources: { share: 6, tikem: 4 } },
      '2026-11-27': { views: 30, count: 20, sources: { share: 15, search: 5 } },
      '2026-11-20': { views: 10, count: 8, sources: { tikem: 8 } },
      '2026-11-19': { views: 5, count: 5 },
    }
    const r = buildViewInsights({
      timezone: 'America/Toronto',
      today,
      days,
      root: { total: 60, views: 80 },
      ticketsSold: 6,
      saves: 3,
      newFollowers: 2,
    })
    expect(r.todayViews).toBe(12)
    expect(r.yesterdayViews).toBe(30)
    expect(r.last7).toEqual({ views: 42, unique: 30 })
    expect(r.prev7).toEqual({ views: 15, unique: 13 })
    expect(r.trendPct).toBe(180)
    expect(r.totals).toEqual({ views: 80, unique: 60 })
    expect(r.sources).toEqual([
      { source: 'share', count: 21 },
      { source: 'tikem', count: 12 },
      { source: 'search', count: 5 },
      // The 5 visitors of the day with no sources recorded read as direct, so the list adds up to the unique visitors.
      { source: 'direct', count: 5 },
    ])
    expect(r.bestDay).toEqual({ day: '2026-11-27', views: 30, unique: 20 })
    expect(r.conversion).toEqual({ tickets: 6, visitors: 60, rate: 0.1 })
    expect(r.saves).toBe(3)
    expect(r.newFollowers).toBe(2)
    expect(r.takeaway).toEqual({ key: 'trend_up', params: { pct: 180 } })
  })

  it('gives no rate when tickets predate the counting', () => {
    const r = buildViewInsights({ timezone: 'UTC', today, days: { [today]: { count: 2 } }, ticketsSold: 40 })
    expect(r.conversion.rate).toBeNull()
    expect(r.totals.unique).toBe(2)
  })
})

describe('takeaway', () => {
  const best = { day: '2026-11-26', views: 9, unique: 7 }
  it('names a dominant source and the best day', () => {
    expect(
      pickTakeaway({ rangeViews: 20, trendPct: null, sources: [{ source: 'share', count: 8 }, { source: 'tikem', count: 2 }], bestDay: best }),
    ).toEqual({ key: 'source_day', params: { source: 'share', day: '2026-11-26' } })
  })
  it('falls back to the best day when no source dominates', () => {
    expect(
      pickTakeaway({
        rangeViews: 20,
        trendPct: 5,
        sources: [
          { source: 'share', count: 3 },
          { source: 'tikem', count: 3 },
          { source: 'search', count: 2 },
        ],
        bestDay: best,
      }).key,
    ).toBe('best_day')
  })
  it('reports a real drop', () => {
    expect(pickTakeaway({ rangeViews: 20, trendPct: -40, sources: [], bestDay: best })).toEqual({ key: 'trend_down', params: { pct: 40 } })
  })
  it('needs a base before calling a trend', () => {
    expect(percentChange(5, 0)).toBeNull()
    const r = buildViewInsights({ timezone: 'UTC', today: '2026-11-28', days: { '2026-11-28': { views: 5 }, '2026-11-20': { views: 1 } }, ticketsSold: 0 })
    expect(r.trendPct).toBeNull()
  })
})

describe('daily summary figures', () => {
  it("reports yesterday and the change from the day before", () => {
    expect(dailySummaryFigures('2026-11-28', { '2026-11-27': { views: 42 }, '2026-11-26': { views: 30 } })).toEqual({
      day: '2026-11-27',
      views: 42,
      delta: 12,
    })
    expect(dailySummaryFigures('2026-12-01', { '2026-11-30': { count: 3 } })).toEqual({ day: '2026-11-30', views: 3, delta: 3 })
  })
  it('says nothing when yesterday had no views', () => {
    expect(dailySummaryFigures('2026-11-28', { '2026-11-28': { views: 50 } })).toBeNull()
  })
})
