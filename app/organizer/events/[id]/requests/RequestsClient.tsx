'use client'

/**
 * Organizer Requests: pending first, approve / decline one by one or all at once.
 *
 * On a draw event (docs/specs/draws-and-bonus-entries.md) the page becomes the
 * draw: a panel with the numbers, Draw N, Close the draw, and tabs In the draw /
 * Picked / Confirmed / Not picked. A row can still be approved by hand.
 * Stitch: 4d0474f2462042c2a23f5eb1dde0fae0 (built within the house rules: 4px
 * corners, rows on a fill with no border, status as dot + label).
 */

import { useCallback, useEffect, useMemo, useState } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslation } from 'react-i18next'
import { Inbox } from 'lucide-react'
import { EditorialSectionHeading } from '@/components/ui/EditorialHeader'
import { EmptyState } from '@/components/ui/kit'
import { useToast } from '@/components/ui/Toast'
import RequestStatusLabel, { attendErrorKey, toneForStatus } from '@/components/attend-requests/RequestStatusLabel'
import { defaultAvatarUrl } from '@/lib/defaultAvatar'
import { intlLocaleFor } from '@/lib/dateLocale'
import { useConfirm } from '@/components/ui/ConfirmProvider'
import { formatEventDateTime, type ClockEvent } from '@/lib/datetime/eventClock'

type DrawSummary = {
  entrants: number
  pending: number
  totalEntries: number
  selected: number
  confirmed: number
  expired: number
  notSelected: number
  seatsAvailable: number | null
  confirmHours: number
  closed: boolean
}

type DrawTab = 'in' | 'picked' | 'confirmed' | 'out'

function drawTabFor(status: string): DrawTab {
  if (status === 'selected') return 'picked'
  if (status === 'approved') return 'confirmed'
  if (status === 'expired' || status === 'not_selected' || status === 'declined') return 'out'
  return 'in'
}

type Row = {
  id: string
  status: 'pending' | 'approving' | 'approved' | 'declined' | 'selected' | 'expired' | 'not_selected'
  entries?: number
  confirm_by?: string | null
  name: string
  email: string
  avatar_url: string | null
  plus_ones: Array<{ first_name: string; phone: string | null }>
  note: string
  quantity: number
  created_at: string | null
  last_error: string | null
}

type Tab = 'pending' | 'approved' | 'declined'

function relativeTime(iso: string | null, locale: string): string {
  const then = iso ? Date.parse(iso) : NaN
  if (!Number.isFinite(then)) return ''
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: 'auto', style: 'short' })
  const s = Math.round((then - Date.now()) / 1000)
  const abs = Math.abs(s)
  if (abs < 60) return rtf.format(s, 'second')
  if (abs < 3600) return rtf.format(Math.round(s / 60), 'minute')
  if (abs < 86400) return rtf.format(Math.round(s / 3600), 'hour')
  return rtf.format(Math.round(s / 86400), 'day')
}

function Avatar({ name, url }: { name: string; url: string | null }) {
  return (
    // eslint-disable-next-line @next/next/no-img-element
    <img
      src={url || defaultAvatarUrl(name || '')}
      alt=""
      className="h-11 w-11 shrink-0 rounded-full object-cover"
    />
  )
}

export default function RequestsClient({
  eventId,
  requiresApproval,
  draw = false,
  clockEvent = null,
}: {
  eventId: string
  requiresApproval: boolean
  draw?: boolean
  clockEvent?: ClockEvent
}) {
  const { t, i18n } = useTranslation('common')
  const confirmDialog = useConfirm()
  const [summary, setSummary] = useState<DrawSummary | null>(null)
  const [drawTab, setDrawTab] = useState<DrawTab>('in')
  const [drawCount, setDrawCount] = useState('')
  const { showToast } = useToast()
  const router = useRouter()
  const [rows, setRows] = useState<Row[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState(false)
  const [tab, setTab] = useState<Tab>('pending')
  // Which row has a call in flight ('*' = approve all). One call at a time.
  const [busy, setBusy] = useState<string | null>(null)
  const locale = intlLocaleFor(i18n.language)

  const api = `/api/organizer/events/${encodeURIComponent(eventId)}/requests`

  const load = useCallback(async () => {
    setLoadError(false)
    try {
      const res = await fetch(api, { cache: 'no-store' })
      if (!res.ok) throw new Error(String(res.status))
      const data = await res.json()
      setRows(Array.isArray(data?.requests) ? data.requests : [])
      setSummary(data?.draw || null)
    } catch {
      setLoadError(true)
    } finally {
      setLoading(false)
    }
  }, [api])

  useEffect(() => {
    load()
  }, [load])

  const groups = useMemo(() => {
    const g: Record<Tab, Row[]> = { pending: [], approved: [], declined: [] }
    for (const r of rows) g[toneForStatus(r.status)].push(r)
    return g
  }, [rows])

  async function act(body: Record<string, unknown>, key: string) {
    if (busy) return
    setBusy(key)
    try {
      const res = await fetch(api, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        showToast({ type: 'error', title: t(attendErrorKey(data?.code)) })
      } else if (body.action === 'draw') {
        showToast({
          type: 'success',
          title: t('draws.organizer.draw_done', { count: Number(data?.picked || 0), hours: summary?.confirmHours ?? 3 }),
        })
        setDrawCount('')
      } else if (body.action === 'close_draw') {
        showToast({ type: 'success', title: t('draws.organizer.close_done', { count: Number(data?.notSelected || 0) }) })
      } else if (body.action === 'approve_all') {
        const approved = Number(data?.approved || 0)
        const failed = Number(data?.failed || 0)
        showToast({
          type: failed > 0 ? 'warning' : 'success',
          title:
            failed > 0
              ? t('attend_requests.organizer.approve_all_partial', { approved, failed })
              : t('attend_requests.organizer.approve_all_done', { count: approved }),
          ...(data?.stoppedBecause ? { message: t(attendErrorKey(data.stoppedBecause)) } : {}),
        })
      } else {
        showToast({
          type: 'success',
          title: t(body.action === 'approve' ? 'attend_requests.organizer.approved_toast' : 'attend_requests.organizer.declined_toast'),
        })
      }
    } catch {
      showToast({ type: 'error', title: t('attend_requests.errors.generic') })
    } finally {
      // Always re-read: the server is the only source of truth for statuses.
      await load()
      setBusy(null)
      // Refresh the layout's pending count on the tab.
      router.refresh()
    }
  }

  const tabs: Array<{ id: Tab; label: string }> = [
    { id: 'pending', label: t('attend_requests.organizer.tab_pending') },
    { id: 'approved', label: t('attend_requests.organizer.tab_approved') },
    { id: 'declined', label: t('attend_requests.organizer.tab_declined') },
  ]
  const visible = groups[tab]
  const pendingCount = groups.pending.length

  if (draw) {
    const drawGroups: Record<DrawTab, Row[]> = { in: [], picked: [], confirmed: [], out: [] }
    for (const r of rows) drawGroups[drawTabFor(r.status)].push(r)
    // In the draw: most entries first, then oldest.
    drawGroups.in.sort((a, b) => Number(b.entries || 1) - Number(a.entries || 1))
    const drawTabs: Array<{ id: DrawTab; label: string }> = [
      { id: 'in', label: t('draws.organizer.tab_in') },
      { id: 'picked', label: t('draws.organizer.tab_picked') },
      { id: 'confirmed', label: t('draws.organizer.tab_confirmed') },
      { id: 'out', label: t('draws.organizer.tab_out') },
    ]
    const seats = summary?.seatsAvailable
    const n = Math.floor(Number(drawCount))
    const countOk = Number.isFinite(n) && n > 0
    // Unlimited capacity needs a count; otherwise the count is optional (fills the seats).
    const canDraw =
      !!summary && !summary.closed && summary.pending > 0 && (seats == null ? countOk : seats > 0) && busy === null
    const deadline = (iso: string | null | undefined) =>
      iso ? formatEventDateTime(iso, clockEvent, i18n.language, { weekday: 'short', hour: 'numeric', minute: '2-digit' }) : ''
    const num = (n: number) => new Intl.NumberFormat(locale).format(n)
    const stats: Array<{ label: string; value: string }> = summary
      ? [
          { label: t('draws.organizer.entrants'), value: num(summary.entrants) },
          { label: t('draws.organizer.total_entries'), value: num(summary.totalEntries) },
          { label: t('draws.organizer.seats_available'), value: seats == null ? t('draws.organizer.no_limit') : num(seats) },
          { label: t('draws.organizer.picked_waiting'), value: num(summary.selected) },
          { label: t('draws.organizer.confirmed'), value: num(summary.confirmed) },
        ]
      : []
    const shown = drawGroups[drawTab]

    async function closeIt() {
      const ok = await confirmDialog({
        title: t('draws.organizer.close'),
        description: t('draws.organizer.close_confirm'),
        confirmLabel: t('draws.organizer.close_yes'),
        cancelLabel: t('draws.organizer.close_cancel'),
        variant: 'danger',
      })
      if (ok) await act({ action: 'close_draw' }, '*')
    }

    return (
      <div className="space-y-6">
        <EditorialSectionHeading title={t('draws.organizer.title')} description={t('draws.organizer.subtitle')} />

        {loading ? (
          <div className="h-40 animate-pulse rounded bg-surface-low" aria-hidden="true" />
        ) : summary ? (
          <section className="space-y-5 rounded bg-surface-low p-4 sm:p-5">
            <dl className="grid grid-cols-2 gap-x-4 gap-y-4 sm:grid-cols-5">
              {stats.map((s) => (
                <div key={s.label} className="min-w-0">
                  <dt className="truncate text-eyebrow font-bold uppercase tracking-[0.12em] text-fg-subtle">{s.label}</dt>
                  <dd className="mt-1 text-xl font-semibold tabular-nums text-fg">{s.value}</dd>
                </div>
              ))}
            </dl>
            {summary.closed ? (
              <RequestStatusLabel tone="declined" label={t('draws.organizer.closed')} />
            ) : (
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
                <label className="block sm:w-44">
                  <span className="text-xs text-fg-muted">{t('draws.organizer.count_label')}</span>
                  <input
                    type="number"
                    inputMode="numeric"
                    min={1}
                    value={drawCount}
                    onChange={(e) => setDrawCount(e.target.value)}
                    placeholder={seats != null ? String(seats) : ''}
                    className="mt-1.5 min-h-10 w-full rounded bg-surface px-3 py-2 text-base tabular-nums text-fg placeholder:text-fg-faint focus:bg-surface-raised focus:outline-none focus:ring-2 focus:ring-brand-400/50 sm:text-sm"
                  />
                </label>
                <button
                  type="button"
                  onClick={() => act({ action: 'draw', ...(countOk ? { count: n } : {}) }, '*')}
                  disabled={!canDraw}
                  className="min-h-10 rounded bg-inverse px-5 py-2 text-sm font-semibold text-on-inverse transition-colors hover:bg-inverse-hover disabled:opacity-50"
                >
                  {busy === '*' ? t('draws.organizer.drawing') : t('draws.organizer.draw')}
                </button>
                <button
                  type="button"
                  onClick={closeIt}
                  disabled={busy !== null}
                  className="min-h-10 rounded bg-surface-raised px-5 py-2 text-sm font-semibold text-fg transition-colors hover:bg-surface-high disabled:opacity-50 sm:ml-auto"
                >
                  {t('draws.organizer.close')}
                </button>
              </div>
            )}
          </section>
        ) : null}

        <div role="tablist" className="scrollbar-hide flex max-w-full gap-1 overflow-x-auto rounded bg-surface-low p-1 sm:inline-flex">
          {drawTabs.map((tb) => (
            <button
              key={tb.id}
              type="button"
              role="tab"
              aria-selected={drawTab === tb.id}
              onClick={() => setDrawTab(tb.id)}
              className={`shrink-0 whitespace-nowrap rounded px-3.5 py-2 text-xs font-semibold uppercase tracking-[0.1em] transition-colors sm:px-4 ${
                drawTab === tb.id ? 'bg-surface-raised text-fg' : 'text-fg-subtle hover:text-fg-soft'
              }`}
            >
              {tb.label} ({drawGroups[tb.id].length})
            </button>
          ))}
        </div>

        {loading ? (
          <div className="space-y-3" aria-hidden="true">
            {[0, 1, 2].map((i) => (
              <div key={i} className="h-20 animate-pulse rounded bg-surface-low" />
            ))}
          </div>
        ) : loadError ? (
          <EmptyState
            title={t('attend_requests.organizer.load_failed')}
            action={
              <button type="button" onClick={load} className="rounded bg-surface-raised px-4 py-2 text-sm font-semibold text-fg hover:bg-surface-high">
                {t('attend_requests.organizer.retry')}
              </button>
            }
          />
        ) : shown.length === 0 ? (
          <EmptyState
            icon={Inbox}
            title={t(`draws.organizer.empty_${drawTab}`)}
            description={drawTab === 'in' ? t('draws.organizer.empty_in_desc') : undefined}
          />
        ) : (
          <ul className="space-y-2">
            {shown.map((r) => {
              const statusLabel =
                r.status === 'selected'
                  ? t('draws.organizer.status_selected')
                  : r.status === 'expired'
                    ? t('draws.organizer.status_expired')
                    : r.status === 'not_selected'
                      ? t('draws.organizer.status_not_selected')
                      : r.status === 'pending' || r.status === 'approving'
                        ? t('draws.organizer.tab_in')
                        : t(`attend_requests.organizer.status_${toneForStatus(r.status)}`)
              const tone = r.status === 'selected' ? 'pending' : toneForStatus(r.status)
              const extra = r.plus_ones.length > 0 ? ` · +${r.plus_ones.length}` : ''
              return (
                <li key={r.id} className="flex flex-col gap-3 rounded bg-surface-low p-4 sm:flex-row sm:items-center">
                  <div className="flex min-w-0 flex-1 items-center gap-3">
                    <Avatar name={r.name} url={r.avatar_url} />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-semibold text-fg">{r.name || r.email}</p>
                      <p className="mt-0.5 truncate text-sm text-fg-muted">
                        {t('draws.organizer.entries', { count: Number(r.entries || 1) })}
                        {extra}
                        {r.status === 'selected' && r.confirm_by ? ` · ${t('draws.organizer.confirm_by', { time: deadline(r.confirm_by) })}` : ''}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 sm:shrink-0">
                    <RequestStatusLabel tone={tone} label={statusLabel} />
                    {r.status === 'pending' && !summary?.closed && (
                      <button
                        type="button"
                        onClick={() => act({ action: 'approve', requestId: r.id }, r.id)}
                        disabled={busy !== null}
                        className="ml-auto min-h-10 rounded bg-surface-raised px-4 py-2 text-sm font-semibold text-fg transition-colors hover:bg-surface-high disabled:opacity-50 sm:ml-2"
                      >
                        {t('draws.organizer.pick_by_hand')}
                      </button>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </div>
    )
  }

  return (
    <div className="space-y-6">
      <EditorialSectionHeading
        title={t('attend_requests.organizer.title')}
        description={t('attend_requests.organizer.subtitle')}
        actions={
          pendingCount > 0 ? (
            <button
              type="button"
              onClick={() => act({ action: 'approve_all' }, '*')}
              disabled={busy !== null}
              className="rounded bg-inverse px-4 py-2.5 text-sm font-semibold text-on-inverse transition-colors hover:bg-inverse-hover disabled:opacity-50"
            >
              {t('attend_requests.organizer.approve_all', { count: pendingCount })}
            </button>
          ) : null
        }
      />

      {!requiresApproval && (
        <p className="rounded bg-surface-low px-4 py-3 text-sm text-fg-muted">{t('attend_requests.organizer.not_enabled')}</p>
      )}

      <div role="tablist" className="inline-flex gap-1 rounded bg-surface-low p-1">
        {tabs.map((tb) => (
          <button
            key={tb.id}
            type="button"
            role="tab"
            aria-selected={tab === tb.id}
            onClick={() => setTab(tb.id)}
            className={`rounded px-3.5 py-2 text-xs font-semibold uppercase tracking-[0.1em] transition-colors sm:px-4 ${
              tab === tb.id ? 'bg-surface-raised text-fg' : 'text-fg-subtle hover:text-fg-soft'
            }`}
          >
            {tb.label} ({groups[tb.id].length})
          </button>
        ))}
      </div>

      {loading ? (
        <div className="space-y-3" aria-hidden="true">
          {[0, 1, 2].map((i) => (
            <div key={i} className="h-24 animate-pulse rounded bg-surface-low" />
          ))}
        </div>
      ) : loadError ? (
        <EmptyState
          title={t('attend_requests.organizer.load_failed')}
          action={
            <button type="button" onClick={load} className="rounded bg-surface-raised px-4 py-2 text-sm font-semibold text-fg hover:bg-surface-high">
              {t('attend_requests.organizer.retry')}
            </button>
          }
        />
      ) : visible.length === 0 ? (
        <EmptyState
          icon={Inbox}
          title={t(`attend_requests.organizer.empty_${tab}`)}
          description={tab === 'pending' ? t('attend_requests.organizer.empty_pending_desc') : undefined}
        />
      ) : (
        <ul className="space-y-3">
          {visible.map((r) => {
            const tone = toneForStatus(r.status)
            const plusLine =
              r.plus_ones.length > 0
                ? `+${r.plus_ones.length}: ${r.plus_ones
                    .map((p) => (p.phone ? `${p.first_name} · ${p.phone}` : p.first_name))
                    .join(', ')}`
                : t('attend_requests.organizer.solo')
            const rowBusy = busy === r.id || busy === '*'
            return (
              <li key={r.id} className="flex flex-col gap-4 rounded bg-surface-low p-4 sm:flex-row sm:items-center sm:p-5">
                <div className="flex min-w-0 flex-1 gap-4">
                  <Avatar name={r.name} url={r.avatar_url} />
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
                      <p className="font-semibold text-fg">{r.name || r.email}</p>
                      {r.email && r.name && <p className="truncate text-xs text-fg-subtle">{r.email}</p>}
                    </div>
                    <p className="mt-1 text-sm text-fg-muted">{plusLine}</p>
                    {r.note && <p className="mt-1.5 text-sm italic text-fg-muted">&ldquo;{r.note}&rdquo;</p>}
                    {r.last_error && tone === 'pending' && (
                      <p className="mt-1.5 text-xs text-warning-soft">
                        {t('attend_requests.organizer.last_error', { reason: t(attendErrorKey(r.last_error)) })}
                      </p>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-3 sm:shrink-0">
                  <RequestStatusLabel tone={tone} label={t(`attend_requests.organizer.status_${tone}`)} />
                  <span className="text-xs text-fg-subtle">{relativeTime(r.created_at, locale)}</span>
                  {tone === 'pending' && (
                    <div className="ml-auto flex gap-2 sm:ml-2">
                      <button
                        type="button"
                        onClick={() => act({ action: 'decline', requestId: r.id }, r.id)}
                        disabled={busy !== null}
                        className="rounded bg-surface-raised px-4 py-2 text-sm font-semibold text-fg transition-colors hover:bg-surface-high disabled:opacity-50"
                      >
                        {t('attend_requests.organizer.decline')}
                      </button>
                      <button
                        type="button"
                        onClick={() => act({ action: 'approve', requestId: r.id }, r.id)}
                        disabled={busy !== null}
                        aria-busy={rowBusy}
                        className="rounded bg-inverse px-4 py-2 text-sm font-semibold text-on-inverse transition-colors hover:bg-inverse-hover disabled:opacity-50"
                      >
                        {t('attend_requests.organizer.approve')}
                      </button>
                    </div>
                  )}
                </div>
              </li>
            )
          })}
        </ul>
      )}
    </div>
  )
}
