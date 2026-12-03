'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import Link from 'next/link'
import { useTranslation } from 'react-i18next'
import { Receipt } from 'lucide-react'
import { FilterBar, FilterChip, OrgEmptyState, OrgErrorState, StatusChip } from '@/components/organizer/ui'
import type { ChipTone } from '@/components/organizer/ui'
import { useConfirm } from '@/components/ui/ConfirmProvider'
import { useToast } from '@/components/ui/Toast'
import { formatMoneyFromCents, normalizeCurrency } from '@/lib/money'
import type { RefundRequestCounts, RefundRequestRow, RefundRequestStatus } from '@/lib/organizer/refundRequests'

type Filter = 'pending' | 'processed' | 'all'

const FILTERS: { value: Filter; key: string }[] = [
  { value: 'pending', key: 'refunds_inbox.filter_pending' },
  { value: 'processed', key: 'refunds_inbox.filter_processed' },
  { value: 'all', key: 'refunds_inbox.filter_all' },
]

const STATUS_TONE: Record<RefundRequestStatus, ChipTone> = {
  pending: 'warning',
  under_review: 'brand',
  approved: 'success',
  denied: 'danger',
}

/**
 * The org's refund requests, pending first (the default filter). Paged with the
 * route's cursor. Approve / Deny confirm first with the attendees drawer's copy,
 * then POST /api/refunds/process; a 202 means the request went to Tikèm.
 */
export default function RefundsInbox({ orgId }: { orgId: string }) {
  const { t, i18n } = useTranslation('organizer')
  const confirm = useConfirm()
  const { showToast } = useToast()

  const [filter, setFilter] = useState<Filter>('pending')
  const [rows, setRows] = useState<RefundRequestRow[]>([])
  const [counts, setCounts] = useState<RefundRequestCounts | null>(null)
  const [nextCursor, setNextCursor] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadingMore, setLoadingMore] = useState(false)
  const [error, setError] = useState(false)
  const [busyId, setBusyId] = useState<string | null>(null)
  const requestSeq = useRef(0)

  const fetchPage = useCallback(
    async (cursor: string | null) => {
      const params = new URLSearchParams({ status: filter, limit: '30' })
      if (orgId) params.set('orgId', orgId)
      if (cursor) params.set('cursor', cursor)
      const res = await fetch(`/api/organizer/refunds?${params.toString()}`, { cache: 'no-store' })
      if (!res.ok) throw new Error(String(res.status))
      return (await res.json()) as { refunds: RefundRequestRow[]; nextCursor: string | null; counts: RefundRequestCounts }
    },
    [filter, orgId],
  )

  const reload = useCallback(async () => {
    const seq = ++requestSeq.current
    setLoading(true)
    setError(false)
    try {
      const data = await fetchPage(null)
      if (seq !== requestSeq.current) return
      setRows(data.refunds || [])
      setCounts(data.counts || null)
      setNextCursor(data.nextCursor || null)
    } catch {
      if (seq === requestSeq.current) setError(true)
    } finally {
      if (seq === requestSeq.current) setLoading(false)
    }
  }, [fetchPage])

  useEffect(() => {
    void reload()
  }, [reload])

  const loadMore = async () => {
    if (!nextCursor) return
    const seq = requestSeq.current
    setLoadingMore(true)
    try {
      const data = await fetchPage(nextCursor)
      if (seq !== requestSeq.current) return
      setRows((prev) => [...prev, ...(data.refunds || [])])
      setNextCursor(data.nextCursor || null)
    } catch {
      showToast({ type: 'error', title: t('refunds_inbox.load_failed') })
    } finally {
      setLoadingMore(false)
    }
  }

  const decide = async (row: RefundRequestRow, action: 'approve' | 'deny') => {
    const ok = await confirm({
      title: action === 'approve' ? t('attendees.refund_request_approve') : t('attendees.refund_request_deny'),
      description: action === 'approve' ? t('attendees.refund_request_approve_body') : t('attendees.refund_request_deny_body'),
      confirmLabel: action === 'approve' ? t('attendees.refund_request_approve') : t('attendees.refund_request_deny'),
      cancelLabel: t('actions.cancel'),
      variant: action === 'deny' ? 'danger' : 'default',
    })
    if (!ok) return
    setBusyId(row.id)
    try {
      const res = await fetch('/api/refunds/process', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticketId: row.ticket_id, action }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(String(data?.error || '') || t('event_tools.generic_error'))
      if (res.status === 202 || data?.code === 'admin_review') {
        showToast({
          type: 'info',
          title: t('attendees.refund_review_title'),
          message:
            data?.reviewReason === 'haiti_manual_approval'
              ? t('attendees.refund_review_haiti_body')
              : t('attendees.refund_review_body'),
        })
      } else {
        showToast({
          type: 'success',
          title: action === 'approve' ? t('attendees.refund_request_approved') : t('attendees.refund_request_denied'),
        })
      }
      await reload()
    } catch (err: any) {
      showToast({ type: 'error', title: t('event_tools.refund_failed'), message: err?.message || t('event_tools.generic_error') })
    } finally {
      setBusyId(null)
    }
  }

  const money = (amount: number, currency: string) =>
    formatMoneyFromCents(Math.round((Number(amount) || 0) * 100), normalizeCurrency(currency, 'HTG'), i18n.language || 'en')

  const day = (iso: string | null) => {
    if (!iso) return ''
    const d = new Date(iso)
    if (Number.isNaN(d.getTime())) return ''
    try {
      return new Intl.DateTimeFormat(i18n.language || 'en', { dateStyle: 'medium' }).format(d)
    } catch {
      return d.toDateString()
    }
  }

  return (
    <div>
      <FilterBar>
        {FILTERS.map((f) => (
          <FilterChip
            key={f.value}
            active={filter === f.value}
            onClick={() => setFilter(f.value)}
            count={f.value === 'pending' ? counts?.pending : undefined}
          >
            {t(f.key)}
          </FilterChip>
        ))}
      </FilterBar>

      <div className="mt-4">
        {loading ? (
          <div className="space-y-2" aria-busy="true">
            {[0, 1, 2].map((i) => (
              <div key={i} className="rounded bg-surface p-4">
                <div className="h-4 w-2/3 animate-pulse rounded bg-surface-raised" />
              </div>
            ))}
          </div>
        ) : error ? (
          <OrgErrorState
            title={t('refunds_inbox.load_failed')}
            action={
              <button type="button" className="h-10 rounded bg-surface-raised px-4 text-sm font-semibold text-fg transition-colors hover:bg-surface-high disabled:opacity-50" onClick={() => void reload()}>
                {t('actions.try_again')}
              </button>
            }
          />
        ) : rows.length === 0 ? (
          <OrgEmptyState
            icon={Receipt}
            title={filter === 'pending' ? t('refunds_inbox.empty_pending') : t('refunds_inbox.empty_all')}
          />
        ) : (
          <ul className="space-y-2">
            {rows.map((row) => {
              const who = row.attendee_name || row.attendee_email || t('refunds_inbox.unknown_attendee')
              return (
                <li key={row.id} className="flex flex-wrap items-start gap-3 rounded bg-surface p-4 sm:flex-nowrap">
                  <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <p className="truncate text-body font-semibold text-fg">{who}</p>
                      <StatusChip tone={STATUS_TONE[row.status]}>{t(`refunds_inbox.status_${row.status}`)}</StatusChip>
                    </div>
                    <p className="mt-0.5 truncate text-meta text-fg-muted">
                      {row.event_id ? (
                        <Link href={`/organizer/events/${row.event_id}/attendees`} className="font-medium text-fg-soft underline-offset-2 hover:underline">
                          {row.event_title || t('refunds_inbox.unknown_event')}
                        </Link>
                      ) : (
                        row.event_title || t('refunds_inbox.unknown_event')
                      )}
                      {' · '}
                      <span className="tabular-nums">{money(row.amount, row.currency)}</span>
                      {row.created_at ? ` · ${day(row.created_at)}` : ''}
                    </p>
                    {row.attendee_name && row.attendee_email ? <p className="truncate text-meta text-fg-muted">{row.attendee_email}</p> : null}
                    <p className="mt-2 line-clamp-3 whitespace-pre-line text-meta text-fg-soft">
                      <span className="text-fg-subtle">{t('attendees.refund_request_reason')}: </span>
                      {row.reason || t('attendees.refund_request_no_reason')}
                    </p>
                    {row.status === 'approved' && row.refunded_amount ? (
                      <p className="mt-1 text-meta text-fg-muted">
                        {t('refunds_inbox.refunded', { amount: money(row.refunded_amount, row.refunded_currency || row.currency) })}
                      </p>
                    ) : null}
                  </div>
                  {row.status === 'pending' ? (
                    <div className="flex w-full shrink-0 gap-2 sm:w-auto">
                      <button
                        type="button"
                        className="flex-1 sm:flex-none h-10 rounded bg-surface-raised px-4 text-sm font-semibold text-fg transition-colors hover:bg-surface-high disabled:opacity-50"
                        disabled={busyId === row.id}
                        onClick={() => void decide(row, 'deny')}
                      >
                        {t('attendees.refund_request_deny')}
                      </button>
                      <button
                        type="button"
                        className="flex-1 sm:flex-none h-10 rounded bg-inverse px-4 text-sm font-semibold text-on-inverse transition-colors hover:bg-inverse-hover disabled:opacity-50"
                        disabled={busyId === row.id}
                        onClick={() => void decide(row, 'approve')}
                      >
                        {t('attendees.refund_request_approve')}
                      </button>
                    </div>
                  ) : null}
                </li>
              )
            })}
          </ul>
        )}

        {!loading && !error && nextCursor ? (
          <div className="mt-4 flex justify-center">
            <button type="button" className="h-10 rounded bg-surface-raised px-4 text-sm font-semibold text-fg transition-colors hover:bg-surface-high disabled:opacity-50" disabled={loadingMore} onClick={() => void loadMore()}>
              {t('refunds_inbox.load_more')}
            </button>
          </div>
        ) : null}
      </div>
    </div>
  )
}
