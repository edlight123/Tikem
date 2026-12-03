'use client'

import { useState } from 'react'
import { useTranslation } from 'react-i18next'

type Day = { date: string; count: number; revenueCents: number }

/**
 * One bar per day with sales. Tap or click a bar to see that day: tickets,
 * revenue and how it compares with the average day. Tap it again to clear.
 * Ported from Tikra (f2007261); colours and sizes from lib/design/tokens.
 */
export function DailySalesChart({ days, currency }: { days: Day[]; currency: string }) {
  const { t, i18n } = useTranslation('organizer')
  const lang = i18n.language || 'en'
  const [picked, setPicked] = useState<number | null>(null)
  const max = Math.max(...days.map((d) => d.count), 1)
  const avg = days.reduce((s, d) => s + d.count, 0) / Math.max(days.length, 1)

  const dayLabel = (iso: string) => {
    try {
      return new Intl.DateTimeFormat(lang, { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' }).format(new Date(`${iso}T12:00:00Z`))
    } catch {
      return iso
    }
  }
  const money = (cents: number) => {
    try {
      return new Intl.NumberFormat(lang, { style: 'currency', currency, currencyDisplay: 'code' }).format(cents / 100)
    } catch {
      return String(cents / 100)
    }
  }
  const d = picked != null ? days[picked] : null
  const vsAvg = d && avg > 0 ? Math.round((d.count / avg - 1) * 100) : null

  return (
    <div>
      <div className="flex items-end gap-1 overflow-x-auto pb-1">
        {days.map(({ date, count }, i) => {
          const heightPct = Math.max((count / max) * 100, 4)
          const on = picked === i
          return (
            <button
              key={date}
              type="button"
              onClick={() => setPicked(on ? null : i)}
              aria-pressed={on}
              aria-label={`${dayLabel(date)}: ${count}`}
              className="group relative flex shrink-0 flex-col items-center gap-1"
              style={{ minWidth: '24px' }}
            >
              <div
                className={`w-4 transition-all ${on ? 'bg-brand-500' : picked != null ? 'bg-fg-faint group-hover:bg-fg-muted' : 'bg-fg/70 group-hover:bg-inverse'}`}
                style={{ height: `${heightPct * 0.8}px`, maxHeight: '80px' }}
              />
              <span className="hidden font-mono tabular-nums text-eyebrow text-fg-faint group-hover:block">{date.slice(5)}</span>
            </button>
          )
        })}
      </div>
      {d && (
        <div className="mt-3 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 text-meta" aria-live="polite">
          <span className="font-semibold text-fg">{dayLabel(d.date)}</span>
          <span className="tabular-nums text-fg-muted">
            {t('event_analytics.day_detail', { count: d.count, revenue: money(d.revenueCents) })}
            {vsAvg !== null && ` · ${t('event_analytics.day_vs_avg', { pct: `${vsAvg > 0 ? '+' : ''}${vsAvg}%` })}`}
          </span>
        </div>
      )}
    </div>
  )
}
