/**
 * The organizer's daily views summary: "Your event X got 42 views yesterday
 * (+12)". Pure decisions here; the cron (app/api/cron/organizer-daily-views)
 * loads the data and sends through sendDiscretionary, so quiet hours, the
 * opt-out (users/{uid}.notify_organizer_daily_views, category
 * 'organizer_daily_views') and the once-a-day cap all apply.
 *
 * Rules:
 *   - only published, upcoming events (the event has not ended yet);
 *   - only when the event had views yesterday (its own time zone);
 *   - at most one per person per day: someone on several events, or on
 *     several orgs, hears about the one with the most views yesterday.
 */

export interface DailyViewsCandidate {
  eventId: string
  title: string
  orgId: string
  /** 'YYYY-MM-DD' in the event's time zone. */
  day: string
  views: number
  /** Views yesterday minus views the day before. */
  delta: number
}

function toDate(v: unknown): Date | null {
  if (!v) return null
  if (v instanceof Date) return isNaN(v.getTime()) ? null : v
  if (typeof (v as any)?.toDate === 'function') {
    const d = (v as any).toDate()
    return d instanceof Date && !isNaN(d.getTime()) ? d : null
  }
  if (typeof v === 'string' || typeof v === 'number') {
    const d = new Date(v)
    return isNaN(d.getTime()) ? null : d
  }
  return null
}

/** Not over yet: the end (or, without one, the start) is still ahead. */
export function isUpcomingEvent(event: Record<string, any> | null | undefined, now: Date): boolean {
  if (!event) return false
  const end = toDate(event.end_datetime) || toDate(event.end_date) || toDate(event.start_datetime) || toDate(event.start_date)
  return Boolean(end && end.getTime() > now.getTime())
}

/** Better candidate first: more views yesterday, then the bigger rise, then a stable id order. */
export function compareCandidates(a: DailyViewsCandidate, b: DailyViewsCandidate): number {
  return b.views - a.views || b.delta - a.delta || a.eventId.localeCompare(b.eventId)
}

/** One event per recipient: the best of everything they would hear about. */
export function pickPerRecipient(
  entries: Iterable<{ userId: string; candidate: DailyViewsCandidate }>,
): Map<string, DailyViewsCandidate> {
  const out = new Map<string, DailyViewsCandidate>()
  for (const { userId, candidate } of entries) {
    if (!userId || candidate.views <= 0) continue
    const current = out.get(userId)
    if (!current || compareCandidates(candidate, current) < 0) out.set(userId, candidate)
  }
  return out
}

/** "+12", "−3", or null when unchanged. */
export function formatDelta(delta: number): string | null {
  if (!delta) return null
  return delta > 0 ? `+${delta}` : `−${Math.abs(delta)}`
}

/** The cap key: one summary per person per UTC day (the cron runs twice a day for time zones). */
export function dailyViewsCapKey(now: Date): string {
  return `daily_views:${now.toISOString().slice(0, 10)}`
}

type DailyViewsLang = 'en' | 'fr' | 'ht'

/** The push copy (Tikèm keeps short push strings in code, like seasonNudge). */
const DAILY_VIEWS_TEXT: Record<DailyViewsLang, Record<string, string>> = {
  en: {
    'dailyViewsPush.title': "Yesterday's views",
    'dailyViewsPush.body': 'Your event {{event}} got {{views}} views yesterday ({{delta}}).',
    'dailyViewsPush.body_same': 'Your event {{event}} got {{views}} views yesterday.',
    'dailyViewsPush.body_one': 'Your event {{event}} got 1 view yesterday.',
    'dailyViewsPush.fallbackEvent': 'your event',
  },
  fr: {
    'dailyViewsPush.title': "Les vues d'hier",
    'dailyViewsPush.body': 'Votre événement {{event}} a eu {{views}} vues hier ({{delta}}).',
    'dailyViewsPush.body_same': 'Votre événement {{event}} a eu {{views}} vues hier.',
    'dailyViewsPush.body_one': 'Votre événement {{event}} a eu 1 vue hier.',
    'dailyViewsPush.fallbackEvent': 'votre événement',
  },
  ht: {
    'dailyViewsPush.title': 'Vizit yè yo',
    'dailyViewsPush.body': 'Evènman ou {{event}} te gen {{views}} vizit yè ({{delta}}).',
    'dailyViewsPush.body_same': 'Evènman ou {{event}} te gen {{views}} vizit yè.',
    'dailyViewsPush.body_one': 'Evènman ou {{event}} te gen 1 vizit yè.',
    'dailyViewsPush.fallbackEvent': 'evènman ou',
  },
}

/** A translator for the recipient's language (users/{uid}.language, English when unset). */
export function dailyViewsText(language: unknown): (key: string, vars?: Record<string, string | number>) => string {
  const code = String(language || 'en').slice(0, 2).toLowerCase()
  const lang: DailyViewsLang = code === 'fr' || code === 'ht' ? code : 'en'
  const table = DAILY_VIEWS_TEXT[lang]
  return (key, vars = {}) =>
    (table[key] ?? DAILY_VIEWS_TEXT.en[key] ?? key).replace(/\{\{(\w+)\}\}/g, (_, k) => String(vars[k] ?? ''))
}

/** Title and body through a translator (dailyViewsText). */
export function dailyViewsCopy(
  t: (key: string, vars?: Record<string, string | number>) => string,
  c: Pick<DailyViewsCandidate, 'title' | 'views' | 'delta'>,
): { title: string; body: string } {
  const event = c.title || t('dailyViewsPush.fallbackEvent')
  const delta = formatDelta(c.delta)
  const body =
    c.views === 1
      ? t('dailyViewsPush.body_one', { event })
      : delta
        ? t('dailyViewsPush.body', { event, views: c.views, delta })
        : t('dailyViewsPush.body_same', { event, views: c.views })
  return { title: t('dailyViewsPush.title'), body }
}
