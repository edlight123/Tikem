'use client'

import { useTranslation } from 'react-i18next'
import { useState } from 'react'
import { ArrowDownRight, ArrowUpRight, Eye } from 'lucide-react'
import type { ViewInsights } from '@/lib/events/view-insights'

/**
 * Page views for one event (lib/events/view-insights.ts): one plain takeaway,
 * four figures, a bar per day for the last 30 days with today picked out, and
 * where visitors came from. Colours and sizes from lib/design/tokens.ts.
 */
export default function ViewInsightsPanel({ insights }: { insights: ViewInsights }) {
  const { t, i18n } = useTranslation('organizer')
  const lang = i18n.language || 'en'
  const nf = new Intl.NumberFormat(lang)

  const dayName = (day: string, opts: Intl.DateTimeFormatOptions) => {
    try {
      return new Intl.DateTimeFormat(lang, { ...opts, timeZone: 'UTC' }).format(new Date(`${day}T12:00:00Z`))
    } catch {
      return day
    }
  }

  const tk = insights.takeaway
  const takeaway =
    tk.key === 'source_day'
      ? t('view_insights.takeaway.source_day', {
          source: t(`view_insights.source_inline.${tk.params.source}`),
          day: dayName(String(tk.params.day), { weekday: 'long' }),
        })
      : tk.key === 'best_day'
        ? t('view_insights.takeaway.best_day', { day: dayName(String(tk.params.day), { weekday: 'long', month: 'short', day: 'numeric' }) })
        : t(`view_insights.takeaway.${tk.key}`, { pct: tk.params.pct })

  const [picked, setPicked] = useState<number | null>(null)
  const max = Math.max(1, ...insights.series.map((p) => p.views))
  const sourceTotal = insights.sources.reduce((s, x) => s + x.count, 0)
  const trend = insights.trendPct
  const conv = insights.conversion

  return (
    <section className="rounded bg-surface p-5" aria-labelledby="view-insights-title">
      <div className="flex items-start justify-between gap-4">
        <div>
          <h2 id="view-insights-title" className="font-display lowercase italic !text-section !leading-snug text-fg">
            {t('view_insights.title')}
          </h2>
          <p className="mt-1 text-meta leading-snug text-fg-muted">{takeaway}</p>
        </div>
        <Eye className="mt-1 h-4 w-4 shrink-0 text-fg-subtle" aria-hidden />
      </div>

      <dl className="mt-4 grid grid-cols-2 gap-x-4 gap-y-3 sm:grid-cols-4">
        <Figure label={t('view_insights.views')} value={nf.format(insights.totals.views)} />
        <Figure label={t('view_insights.unique')} value={nf.format(insights.totals.unique)} />
        <Figure
          label={t('view_insights.last7')}
          value={nf.format(insights.last7.views)}
          caption={
            trend !== null ? (
              <span className={`inline-flex items-center gap-0.5 ${trend >= 0 ? 'text-success' : 'text-danger'}`}>
                {trend >= 0 ? <ArrowUpRight className="h-3 w-3" aria-hidden /> : <ArrowDownRight className="h-3 w-3" aria-hidden />}
                {t('view_insights.trend', { pct: `${trend > 0 ? '+' : ''}${trend}%` })}
              </span>
            ) : undefined
          }
        />
        <Figure
          label={t('view_insights.conversion')}
          value={conv.rate !== null ? `${(conv.rate * 100).toFixed(conv.rate < 0.1 ? 1 : 0)}%` : '–'}
          caption={
            conv.rate !== null
              ? t('view_insights.conversion_caption', { tickets: nf.format(conv.tickets), visitors: nf.format(conv.visitors) })
              : t('view_insights.not_enough')
          }
        />
      </dl>

      {/* Views per day: one bar per day, today in the brand teal. The line above
          reads today, or the bar last clicked. */}
      <div className="mt-5">
        {(() => {
          const shown = picked != null && insights.series[picked] ? insights.series[picked] : insights.series.find((p) => p.day === insights.today)
          const isTodayShown = !shown || shown.day === insights.today
          const count = shown ? shown.views : insights.todayViews
          return (
            <p className="mb-2 text-meta tabular-nums text-fg-soft" aria-live="polite">
              <span className="font-semibold text-fg">
                {isTodayShown ? t('view_insights.today') : dayName(shown!.day, { weekday: 'long', month: 'short', day: 'numeric' })}
              </span>
              {' · '}
              {t('view_insights.views_count', { count, formatted: nf.format(count) })}
            </p>
          )
        })()}
        <div className="flex h-20 items-end gap-[3px]" role="group" aria-label={t('view_insights.chart_label')}>
          {insights.series.map((p, idx) => {
            const isToday = p.day === insights.today
            const h = p.views > 0 ? Math.max(6, Math.round((p.views / max) * 100)) : 3
            return (
              <button
                key={p.day}
                type="button"
                onClick={() => setPicked(picked === idx ? null : idx)}
                aria-pressed={picked === idx}
                aria-label={t('view_insights.day_title', { date: dayName(p.day, { month: 'short', day: 'numeric' }), count: nf.format(p.views) })}
                className="flex h-full flex-1 items-end"
              >
                <span
                  className={`block w-full ${picked === idx ? 'bg-inverse' : isToday ? 'bg-brand-500' : p.views > 0 ? 'bg-fg-faint hover:bg-fg-subtle' : 'bg-surface-raised'}`}
                  style={{ height: `${h}%` }}
                />
              </button>
            )
          })}
        </div>
        <div className="mt-1.5 flex justify-between text-eyebrow tabular-nums text-fg-subtle">
          <span>{insights.series[0] ? dayName(insights.series[0].day, { month: 'short', day: 'numeric' }) : ''}</span>
          <span>
            {insights.series.length > 2
              ? dayName(insights.series[Math.floor(insights.series.length / 2)].day, { month: 'short', day: 'numeric' })
              : ''}
          </span>
          <span className="font-semibold text-fg-soft">
            {insights.today ? `${dayName(insights.today, { month: 'short', day: 'numeric' })} · ${t('view_insights.today_lower')}` : ''}
          </span>
        </div>
      </div>

      <div className="mt-5">
        <h3 className="!text-eyebrow !leading-normal font-semibold uppercase tracking-[0.1em] text-fg-subtle">{t('view_insights.sources_title')}</h3>
        {sourceTotal === 0 ? (
          <p className="mt-2 text-meta text-fg-subtle">{t('view_insights.sources_empty')}</p>
        ) : (
          <ul className="mt-2 space-y-2">
            {insights.sources.map((s) => {
              const pct = (s.count / sourceTotal) * 100
              return (
                <li key={s.source}>
                  <div className="flex items-baseline justify-between text-meta">
                    <span className="text-fg-soft">{t(`view_insights.source.${s.source}`)}</span>
                    <span className="tabular-nums text-fg">
                      {nf.format(s.count)} <span className="text-fg-subtle">({pct.toFixed(0)}%)</span>
                    </span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded bg-surface-raised">
                    <div className="h-full rounded bg-fg-muted" style={{ width: `${Math.max(pct, 2)}%` }} />
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>

      {(insights.saves !== null || insights.newFollowers !== null) && (
        <div className="mt-4 flex flex-wrap gap-x-5 gap-y-1">
          {insights.saves !== null && (
            <span className="text-caption text-fg-muted">
              {t('view_insights.saves')} <b className="tabular-nums text-fg">{nf.format(insights.saves)}</b>
            </span>
          )}
          {insights.newFollowers !== null && (
            <span className="text-caption text-fg-muted">
              {t('view_insights.followers')} <b className="tabular-nums text-fg">{nf.format(insights.newFollowers)}</b>
            </span>
          )}
        </div>
      )}

      <p className="mt-3 text-eyebrow text-fg-subtle">{t('view_insights.note')}</p>
    </section>
  )
}

function Figure({ label, value, caption }: { label: string; value: string; caption?: React.ReactNode }) {
  return (
    <div>
      <dt className="text-eyebrow font-semibold uppercase tracking-[0.1em] text-fg-subtle">{label}</dt>
      <dd className="mt-0.5 text-title font-semibold leading-tight tabular-nums text-fg">{value}</dd>
      {caption ? <dd className="mt-0.5 text-caption text-fg-subtle">{caption}</dd> : null}
    </div>
  )
}
