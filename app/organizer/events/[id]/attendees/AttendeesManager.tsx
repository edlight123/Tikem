'use client'

import { useTranslation } from 'react-i18next'

import { useState, useMemo } from 'react'
import { useRouter } from 'next/navigation'
import { Mail, User, CreditCard, Calendar, Check, AlertCircle, QrCode, AlertTriangle, Send } from 'lucide-react'
import { format } from 'date-fns'
import { formatMoneyFromCents, normalizeCurrency } from '@/lib/money'
import { useToast } from '@/components/ui/Toast'
import {
  SearchInput,
  FilterBar,
  FilterChip,
  OrgDataTable,
  OrgEmptyState,
  Drawer,
  StatusChip,
} from '@/components/organizer/ui'
import type { OrgColumn } from '@/components/organizer/ui'
import { ExportButtons } from '@/components/exports/ExportButtons'
import { downloadExport } from '@/lib/exports/download'
import { EMPTY_VALUE } from '@/lib/format'
import { doorBalance, doorMoney } from '@/lib/tickets/pay-at-door'
import {
  ticketDisplayKey,
  ticketDisplayLabelKey,
  ticketDisplayTone,
  ticketIsActionable,
} from '@/lib/organizer/ticketStatusDisplay'
import RegistrationAnswersList from '@/components/registration-questions/RegistrationAnswersList'
import { formatAnswerValue, type StoredAnswer } from '@/lib/registration-questions/questions'

interface Ticket {
  id: string
  qr_code_data: string
  status: string
  attendee_id: string
  event_id: string
  ticket_tier_id?: string
  price_paid: number
  currency?: string | null
  /** Pay at the door (lib/tickets/pay-at-door). */
  payment_method?: string
  door_price?: number
  door_currency?: string
  door_paid?: boolean
  quantity: number
  checked_in?: boolean
  checked_in_at?: string | null
  ticket_type?: string
  source?: string
  is_guest?: boolean
  purchased_at: string
  /** 'requested' while the attendee's refund request waits on the organizer. */
  refund_status?: string
  refund_reason?: string
  /** Answers to the organizer's registration questions (lib/registration-questions). */
  registration_answers?: StoredAnswer[]
  attendee?: {
    id: string
    full_name?: string
    /** Plus-one or family member: who registered them. */
    guest_of?: string
    is_child?: boolean
    email?: string
    phone_number?: string
  } | null
}

interface AttendeesManagerProps {
  eventId: string
  eventTitle: string
  tickets: Ticket[]
  ticketsError?: boolean
}

type FilterStatus = 'all' | 'checked-in' | 'not-checked-in' | 'refund-requests' | 'refunded' | 'cancelled'

const STATUS_FILTERS: { value: FilterStatus; labelKey: string }[] = [
  { value: 'all', labelKey: 'event_tools.filter_all' },
  { value: 'checked-in', labelKey: 'event_tools.status_checked_in' },
  { value: 'not-checked-in', labelKey: 'event_tools.filter_not_in' },
  { value: 'refund-requests', labelKey: 'attendees.refund_requests' },
  { value: 'refunded', labelKey: 'event_tools.filter_refunds' },
  { value: 'cancelled', labelKey: 'event_tools.status_cancelled' },
]

const refundRequested = (t: Ticket) => t.refund_status === 'requested' && ticketIsActionable(t.status)

const isIn = (t: Ticket) => Boolean(t.checked_in_at) || t.checked_in === true
const keyOf = (t: Ticket) => ticketDisplayKey(t.status, isIn(t))

function matchesFilter(t: Ticket, f: FilterStatus): boolean {
  const k = keyOf(t)
  if (f === 'checked-in') return k === 'checked_in'
  if (f === 'not-checked-in') return k === 'valid'
  if (f === 'refund-requests') return refundRequested(t)
  if (f === 'refunded') return k === 'refunded' || k === 'refund_pending'
  if (f === 'cancelled') return k === 'cancelled' || k === 'not_valid'
  return true
}

function TicketStatus({ t, tx }: { t: Ticket; tx: (k: string) => string }) {
  const k = keyOf(t)
  return <StatusChip className="!normal-case" tone={ticketDisplayTone(k)}>{tx(ticketDisplayLabelKey(k))}</StatusChip>
}

/**
 * Pay at the door (lib/tickets/pay-at-door): what this ticket still owes on
 * arrival, or that it was paid. Dot + label, never a pill. Cash taken at the
 * door is the organizer's own: no Tikem fee, not part of payouts.
 */
function DoorLine({ t, className = '' }: { t: Ticket; className?: string }) {
  const { t: tx, i18n } = useTranslation('organizer')
  const door = doorBalance(t as any)
  if (!door) return null
  const amount = doorMoney(door.paid ? Number(t.door_price) || 0 : door.owes, door.currency, i18n.language)
  return (
    <p className={`mt-0.5 flex items-center gap-1.5 text-xs text-fg-muted ${className}`}>
      <span aria-hidden="true" className={`h-1.5 w-1.5 rounded-full ${door.paid ? 'bg-success' : 'bg-warning'}`} />
      {door.paid ? tx('attendees.door_paid', { amount }) : tx('attendees.door_owes', { amount })}
    </p>
  )
}

// Built per render rather than defined once: the status cells are translated,
// and a module-level constant has no hook to read them from.
const buildColumns = (tx: (k: string) => string): OrgColumn<Ticket>[] => [
  {
    key: 'attendee',
    header: tx('event_tools.col_attendee'),
    sortable: true,
    sortAccessor: (t: Ticket) => t.attendee?.full_name || '',
    render: (t: Ticket) => (
      <div className="flex items-center gap-3">
        <div className="grid h-9 w-9 shrink-0 place-items-center rounded-full bg-surface-raised">
          <User className="h-4 w-4 text-brand-300" />
        </div>
        <div className="min-w-0">
          <p className="truncate font-medium text-fg">
            {t.attendee?.full_name || t.attendee?.email || tx('event_tools.guest')}
            {t.attendee?.is_child && <ChildTag />}
          </p>
          {t.attendee?.guest_of ? (
            <p className="truncate text-xs text-fg-muted">{tx('attendees.with')} {t.attendee.guest_of}</p>
          ) : (
            <p className="truncate text-xs text-fg-muted sm:hidden">{t.attendee?.full_name ? t.attendee?.email || '' : ''}</p>
          )}
        </div>
      </div>
    ),
  },
  {
    key: 'email',
    header: tx('actions.email'),
    sortable: true,
    sortAccessor: (t: Ticket) => t.attendee?.email || '',
    render: (t: Ticket) => (
      <span className="text-sm text-fg-muted">{t.attendee?.email || EMPTY_VALUE}</span>
    ),
    cellClassName: 'hidden sm:table-cell',
    headerClassName: 'hidden sm:table-cell',
  },
  {
    key: 'status',
    header: tx('event_tools.col_status'),
    render: (t: Ticket) => (
      <div>
        <TicketStatus t={t} tx={tx} />
        <DoorLine t={t} />
        {t.checked_in_at && keyOf(t) === 'checked_in' && (
          <p className="mt-0.5 font-mono tabular-nums text-xs text-fg-muted">
            {format(new Date(t.checked_in_at), 'MMM d, h:mm a')}
          </p>
        )}
      </div>
    ),
  },
  {
    key: 'purchased_at',
    header: tx('attendees.purchased'),
    sortable: true,
    sortAccessor: (t: Ticket) => t.purchased_at,
    render: (t: Ticket) => (
      <span className="font-mono tabular-nums text-sm text-fg-muted">
        {format(new Date(t.purchased_at), 'MMM d, yyyy')}
      </span>
    ),
    cellClassName: 'hidden lg:table-cell',
    headerClassName: 'hidden lg:table-cell',
  },
]

export function AttendeesManager({ eventId, eventTitle, tickets, ticketsError = false }: AttendeesManagerProps) {
  const { t: tx, i18n } = useTranslation('organizer')
  const { showToast } = useToast()

  const router = useRouter()
  const [searchQuery, setSearchQuery] = useState('')
  const [filterStatus, setFilterStatus] = useState<FilterStatus>('all')
  const [selectedTicket, setSelectedTicket] = useState<Ticket | null>(null)
  const { t: te } = useTranslation('events')

  // Registration answers get a column once anyone has answered (first two, short).
  const columns = useMemo(() => {
    const base = buildColumns(tx)
    if (!tickets.some((t) => (t.registration_answers || []).length > 0)) return base
    const yesNo = {
      yes: te('registrationQuestions.yes', { defaultValue: 'Yes' }),
      no: te('registrationQuestions.no', { defaultValue: 'No' }),
    }
    const answersColumn: OrgColumn<Ticket> = {
      key: 'registration_answers',
      header: te('registrationQuestions.column', { defaultValue: 'Answers' }),
      render: (t: Ticket) => {
        const list = t.registration_answers || []
        if (list.length === 0) return <span className="text-sm text-fg-subtle">{EMPTY_VALUE}</span>
        return (
          <div className="max-w-[260px] space-y-0.5">
            {list.slice(0, 2).map((a, i) => (
              <p key={i} className="truncate text-xs text-fg-muted">
                <span className="text-fg-subtle">{a.label}: </span>
                {a.sensitive ? '•••' : formatAnswerValue(a, yesNo)}
              </p>
            ))}
            {list.length > 2 && <p className="text-xs text-fg-subtle">+{list.length - 2}</p>}
          </div>
        )
      },
      cellClassName: 'hidden xl:table-cell',
      headerClassName: 'hidden xl:table-cell',
    }
    return [...base, answersColumn]
  }, [tickets, tx, te])

  const stats = useMemo(() => {
    const count = (f: FilterStatus) => tickets.filter((t) => matchesFilter(t, f)).length
    return {
      all: tickets.length,
      'checked-in': count('checked-in'),
      'not-checked-in': count('not-checked-in'),
      'refund-requests': count('refund-requests'),
      refunded: count('refunded'),
      cancelled: count('cancelled'),
    } as Record<FilterStatus, number>
  }, [tickets])
  const liveCount = stats['checked-in'] + stats['not-checked-in']

  const filteredTickets = useMemo(() => {
    let filtered = tickets.filter((t) => matchesFilter(t, filterStatus))

    if (searchQuery) {
      const q = searchQuery.toLowerCase()
      filtered = filtered.filter(
        (t) =>
          t.attendee?.full_name?.toLowerCase().includes(q) ||
          t.attendee?.email?.toLowerCase().includes(q) ||
          t.attendee?.phone_number?.toLowerCase().includes(q) ||
          t.id.toLowerCase().includes(q)
      )
    }

    return filtered
  }, [tickets, filterStatus, searchQuery])

  // Who an update reaches: one email per address, live tickets only.
  const updateRecipients = useMemo(() => {
    const emails = new Set<string>()
    for (const t of tickets) {
      if (!ticketIsActionable(t.status)) continue
      const e = (t.attendee?.email || '').trim().toLowerCase()
      if (e) emails.add(e)
    }
    return emails.size
  }, [tickets])
  const [composeOpen, setComposeOpen] = useState(false)

  // Excel = the full list (every ticket, with its state); PDF = the printable
  // door sheet. Both are rendered on the server and saved under its file name.
  const lang = (i18n.language || 'en').slice(0, 2)
  const handleExport = (format: 'pdf' | 'xlsx') =>
    downloadExport(
      format === 'pdf'
        ? `/api/organizer/events/${encodeURIComponent(eventId)}/attendees/pdf?lang=${encodeURIComponent(lang)}`
        : `/api/organizer/events/${encodeURIComponent(eventId)}/export-attendees?format=xlsx&lang=${encodeURIComponent(lang)}`,
      undefined,
      `${eventTitle || 'Tikem'}.${format}`
    )

  const mobileCard = (t: Ticket) => (
    <button
      key={t.id}
      type="button"
      onClick={() => setSelectedTicket(t)}
      className="flex w-full items-center gap-3 p-4 text-left hover:bg-surface active:bg-surface-raised"
    >
      <div className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-surface-raised">
        <User className="h-5 w-5 text-brand-300" />
      </div>
      <div className="min-w-0 flex-1">
        <p className="truncate font-medium text-fg">
          {t.attendee?.full_name || t.attendee?.email || tx('event_tools.guest')}
          {t.attendee?.is_child && <ChildTag />}
        </p>
        <p className="truncate text-xs text-fg-muted">
          {t.attendee?.guest_of
            ? `${tx('attendees.with')} ${t.attendee.guest_of}`
            : t.attendee?.full_name ? t.attendee?.email || '' : ''}
        </p>
      </div>
      <div className="text-right">
        <TicketStatus t={t} tx={tx} />
        <DoorLine t={t} className="justify-end" />
      </div>
    </button>
  )

  return (
    <>
      {ticketsError && (
        <div className="mb-4 flex items-start gap-3 rounded-xl bg-danger-strong/10 px-4 py-3">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-danger-soft" />
          <div className="min-w-0">
            <p className="text-sm font-semibold text-fg">Couldn&apos;t load attendees</p>
            <p className="mt-0.5 text-sm text-fg-muted">
              Something went wrong fetching tickets for this event.{' '}
              <button
                type="button"
                onClick={() => router.refresh()}
                className="font-semibold text-brand-300 underline underline-offset-2 hover:text-brand-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
              >
                {tx('actions.try_again')}
              </button>
            </p>
          </div>
        </div>
      )}

      {/* KPI row: live tickets only; refunds are counted apart, never as attendees. */}
      <div className="mb-6 grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: tx('event_tools.kpi_valid'), value: liveCount, color: 'text-fg' },
          { label: tx('event_tools.status_checked_in'), value: stats['checked-in'], color: 'text-success-soft' },
          { label: tx('event_tools.filter_not_in'), value: stats['not-checked-in'], color: 'text-fg-soft' },
          { label: tx('event_tools.kpi_refunded_cancelled'), value: stats.refunded + stats.cancelled, color: 'text-danger-soft' },
        ].map((k) => (
          <div key={k.label} className="rounded bg-surface p-4">
            <p className="label-mono uppercase text-fg-muted">{k.label}</p>
            <p className={`mt-1 font-mono tabular-nums text-2xl font-bold ${k.color}`}>{k.value}</p>
          </div>
        ))}
      </div>

      {/* Toolbar */}
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center">
        <SearchInput
          value={searchQuery}
          onChange={setSearchQuery}
          placeholder={tx('attendees.search_placeholder')}
          className="flex-1"
        />
        <div className="flex shrink-0 gap-2">
          <ExportButtons
            onExport={handleExport}
            disabled={tickets.length === 0}
            labels={{ pdf: tx('exports.pdf'), excel: tx('exports.excel'), group: tx('exports.group') }}
            onError={(e: any) => showToast({ type: 'error', title: tx('exports.failed'), message: e?.message || tx('event_tools.generic_error') })}
          />
          <button
            type="button"
            onClick={() => setComposeOpen(true)}
            disabled={updateRecipients === 0}
            className="inline-flex h-11 items-center gap-2 rounded bg-inverse px-4 text-sm font-semibold text-on-inverse transition-colors hover:bg-inverse-hover disabled:opacity-40 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            <Mail className="h-4 w-4" />
            <span className="hidden sm:inline">{tx('event_tools.email_attendees')}</span>
          </button>
        </div>
      </div>

      {/* Status filter chips */}
      <FilterBar className="mb-4">
        {STATUS_FILTERS.filter((f) => f.value !== 'refund-requests' || stats['refund-requests'] > 0 || filterStatus === f.value).map((f) => (
          <FilterChip
            key={f.value}
            active={filterStatus === f.value}
            onClick={() => setFilterStatus(f.value)}
            count={stats[f.value]}
          >
            {tx(f.labelKey)}
          </FilterChip>
        ))}
      </FilterBar>

      {/* Table */}
      <OrgDataTable<Ticket>
        columns={columns}
        rows={filteredTickets}
        rowKey={(t) => t.id}
        onRowClick={(t) => setSelectedTicket(t)}
        renderMobileCard={mobileCard}
        empty={
          <OrgEmptyState
            variant="quiet"
            icon={User}
            title={searchQuery || filterStatus !== 'all' ? tx('event_tools.no_match') : tx('event_tools.no_attendees')}
          />
        }
      />

      {/* Detail drawer */}
      <Drawer
        open={selectedTicket !== null}
        onClose={() => setSelectedTicket(null)}
        title={tx('attendees.attendee_details')}
        size="md"
        footer={
          selectedTicket ? (
            ticketIsActionable(selectedTicket.status) ? (
              <AttendeeActions key={selectedTicket.id} ticket={selectedTicket} eventId={eventId} />
            ) : (
              <p className="text-sm text-fg-muted">{tx('event_tools.no_actions_for_status')}</p>
            )
          ) : undefined
        }
      >
        {selectedTicket && <AttendeeDetail ticket={selectedTicket} />}
        {selectedTicket && (selectedTicket.registration_answers || []).length > 0 && (
          <section className="px-6 pb-6">
            <p className="label-mono uppercase mb-3 text-fg-muted">
              {te('registrationQuestions.answersTitle', { defaultValue: 'Registration answers' })}
            </p>
            <RegistrationAnswersList answers={selectedTicket.registration_answers || []} />
          </section>
        )}
      </Drawer>

      <EmailAttendeesSheet
        open={composeOpen}
        onClose={() => setComposeOpen(false)}
        eventId={eventId}
        recipients={updateRecipients}
      />
    </>
  )
}

function AttendeeDetail({ ticket }: { ticket: Ticket }) {
  const { t: tx } = useTranslation('organizer')

  return (
    <div className="space-y-6 p-6">
      {/* Attendee info */}
      <section>
        <p className="label-mono uppercase mb-3 text-fg-muted">
          {tx('attendees.attendee_information')}
        </p>
        <div className="space-y-3">
          <InfoRow icon={<User className="h-4 w-4" />} label={tx('event_tools.name')}>
            {ticket.attendee?.full_name || EMPTY_VALUE}
          </InfoRow>
          <InfoRow icon={<Mail className="h-4 w-4" />} label={tx('actions.email')}>
            {ticket.attendee?.email || EMPTY_VALUE}
          </InfoRow>
          <InfoRow
            icon={
              <svg className="h-4 w-4" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 5a2 2 0 012-2h3.28a1 1 0 01.948.684l1.498 4.493a1 1 0 01-.502 1.21l-2.257 1.13a11.042 11.042 0 005.516 5.516l1.13-2.257a1 1 0 011.21-.502l4.493 1.498a1 1 0 01.684.949V19a2 2 0 01-2 2h-1C9.716 21 3 14.284 3 6V5z" />
              </svg>
            }
            label={tx('actions.phone')}
          >
            {ticket.attendee?.phone_number || EMPTY_VALUE}
          </InfoRow>
        </div>
      </section>

      {/* Ticket info */}
      <section>
        <p className="label-mono uppercase mb-3 text-fg-muted">
          {tx('attendees.ticket_information')}
        </p>
        <div className="space-y-3">
          <InfoRow icon={<QrCode className="h-4 w-4" />} label={tx('attendees.ticket_id')}>
            <span className="font-code text-sm">{ticket.id}</span>
          </InfoRow>
          <InfoRow icon={<Check className="h-4 w-4" />} label={tx('event_tools.col_status')}>
            <TicketStatus t={ticket} tx={tx} />
          </InfoRow>
          <InfoRow icon={<Calendar className="h-4 w-4" />} label={tx('attendees.purchased')}>
            <span className="font-mono tabular-nums">{format(new Date(ticket.purchased_at), 'MMMM d, yyyy h:mm a')}</span>
          </InfoRow>
          <InfoRow
            icon={
              ticket.checked_in_at ? (
                <Check className="h-4 w-4 text-success-soft" />
              ) : (
                <AlertCircle className="h-4 w-4 text-warning-soft" />
              )
            }
            label={tx('attendees.check_in')}
          >
            {ticket.checked_in_at ? (
              <span className="font-mono tabular-nums text-success-soft">
                {format(new Date(ticket.checked_in_at), 'MMM d, h:mm a')}
              </span>
            ) : (
              <span className="text-warning-soft">{tx('attendees.not_checked_in')}</span>
            )}
          </InfoRow>
          <InfoRow icon={<CreditCard className="h-4 w-4" />} label={tx('attendees.price_paid')}>
            <span className="font-mono tabular-nums text-brand-300">{formatMoneyFromCents(
              Math.round(Number(ticket.price_paid || 0) * 100),
              normalizeCurrency(ticket.currency, 'HTG')
            )}</span>
          </InfoRow>
          {doorBalance(ticket as any) && (
            <InfoRow icon={<CreditCard className="h-4 w-4" />} label={tx('attendees.pay_at_door')}>
              <DoorLine t={ticket} />
            </InfoRow>
          )}
        </div>
      </section>
    </div>
  )
}

function InfoRow({
  icon,
  label,
  children,
}: {
  icon: React.ReactNode
  label: string
  children: React.ReactNode
}) {
  return (
    <div className="flex gap-3">
      <span className="mt-0.5 shrink-0 text-fg-subtle">{icon}</span>
      <div>
        <p className="text-xs text-fg-muted">{label}</p>
        <p className="font-medium text-fg">{children}</p>
      </div>
    </div>
  )
}

function AttendeeActions({ ticket, eventId }: { ticket: Ticket; eventId: string }) {
  const { t: tx } = useTranslation('organizer')

  const router = useRouter()
  const { showToast } = useToast()
  const [loading, setLoading] = useState(false)
  const [confirmingRefund, setConfirmingRefund] = useState(false)

  const handleResendTicket = async () => {
    setLoading(true)
    try {
      const res = await fetch('/api/resend-ticket', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticketId: ticket.id }),
      })
      if (!res.ok) {
        const data = await res.json().catch(() => ({}))
        throw new Error(String(data?.error || '') || tx('event_tools.generic_error'))
      }
      showToast({ type: 'success', title: tx('event_tools.resent_title'), message: tx('event_tools.resent_body') })
    } catch (err: any) {
      showToast({ type: 'error', title: tx('event_tools.resend_failed'), message: err?.message || tx('event_tools.generic_error') })
    } finally {
      setLoading(false)
    }
  }

  const handleRefund = async () => {
    setConfirmingRefund(false)
    setLoading(true)
    try {
      const res = await fetch('/api/refund-ticket', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticketId: ticket.id }),
      })
      if (!res.ok) {
        // The route says why (not refundable, already refunded, balance, ...).
        const data = await res.json().catch(() => ({}))
        const skip = String(data?.skipped?.[0]?.reason || '')
        const why =
          String(data?.failed?.[0]?.reason || '') ||
          (skip === 'checked_in' ? tx('event_tools.refund_skip_checked_in') : '') ||
          (skip ? `${data?.error || ''} (${skip.replace(/_/g, ' ')})` : '') ||
          String(data?.error || data?.message || '')
        throw new Error(why || tx('event_tools.generic_error'))
      }
      if (res.status === 202) {
        // Not covered by the remaining balance, or a Haiti event (every refund
        // is approved by Tikèm): a Tikèm admin decides.
        const data = await res.json().catch(() => ({}))
        showToast({
          type: 'info',
          title: tx('attendees.refund_review_title'),
          message:
            data?.reviewReason === 'haiti_manual_approval'
              ? tx('attendees.refund_review_haiti_body')
              : tx('attendees.refund_review_body'),
        })
      } else {
        showToast({ type: 'success', title: tx('event_tools.refund_done_title'), message: tx('event_tools.refund_done_body') })
      }
      router.refresh()
    } catch (err: any) {
      showToast({ type: 'error', title: tx('event_tools.refund_failed'), message: err?.message || tx('event_tools.generic_error') })
    } finally {
      setLoading(false)
    }
  }

  // The attendee asked for a refund: decide it (POST /api/refunds/process, the
  // app's Refund requests screen). Approve runs the same refund execution as
  // the app; Deny closes the request and tells them.
  const [deciding, setDeciding] = useState<'approve' | 'deny' | null>(null)
  const handleDecision = async (action: 'approve' | 'deny') => {
    setDeciding(null)
    setLoading(true)
    try {
      const res = await fetch('/api/refunds/process', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticketId: ticket.id, action }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) throw new Error(String(data?.error || '') || tx('event_tools.generic_error'))
      if (res.status === 202 || data?.status === 'admin_review') {
        showToast({
          type: 'info',
          title: tx('attendees.refund_review_title'),
          message:
            data?.reviewReason === 'haiti_manual_approval'
              ? tx('attendees.refund_review_haiti_body')
              : tx('attendees.refund_review_body'),
        })
      } else {
        showToast({
          type: 'success',
          title: action === 'approve' ? tx('attendees.refund_request_approved') : tx('attendees.refund_request_denied'),
        })
      }
      router.refresh()
    } catch (err: any) {
      showToast({ type: 'error', title: tx('event_tools.refund_failed'), message: err?.message || tx('event_tools.generic_error') })
    } finally {
      setLoading(false)
    }
  }

  return (
    <div className="space-y-3 p-4">
      {refundRequested(ticket) && (
        // A fill, not a tinted box: the amber dot says "waiting on you" (POSH §2.7).
        <div className="rounded bg-surface-raised p-3">
          <p className="flex items-center gap-2 text-sm font-semibold text-fg">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" aria-hidden />
            {tx('attendees.refund_requests')}
          </p>
          <p className="mt-1 whitespace-pre-line text-sm text-fg-soft">
            <span className="text-fg-subtle">{tx('attendees.refund_request_reason')}: </span>
            {ticket.refund_reason || tx('attendees.refund_request_no_reason')}
          </p>
          {deciding ? (
            <>
              <p className="mt-3 text-sm text-fg">
                {deciding === 'approve' ? tx('attendees.refund_request_approve_body') : tx('attendees.refund_request_deny_body')}
              </p>
              <div className="mt-3 flex gap-2">
                <button
                  type="button"
                  onClick={() => setDeciding(null)}
                  disabled={loading}
                  className="h-10 flex-1 rounded bg-surface-raised text-sm font-semibold text-fg-soft transition-colors hover:bg-surface-high hover:text-fg disabled:opacity-50"
                >
                  {tx('actions.cancel')}
                </button>
                <button
                  type="button"
                  onClick={() => handleDecision(deciding)}
                  disabled={loading}
                  className={`h-10 flex-1 rounded text-sm font-semibold transition-colors disabled:opacity-50 ${
                    deciding === 'approve' ? 'bg-inverse text-on-inverse hover:bg-inverse-hover' : 'bg-danger-strong text-fg'
                  }`}
                >
                  {deciding === 'approve' ? tx('attendees.refund_request_approve') : tx('attendees.refund_request_deny')}
                </button>
              </div>
            </>
          ) : (
            <div className="mt-3 flex gap-2">
              <button
                type="button"
                onClick={() => setDeciding('deny')}
                disabled={loading}
                className="h-10 flex-1 rounded bg-surface-raised text-sm font-semibold text-fg transition-colors hover:bg-surface-high disabled:opacity-50"
              >
                {tx('attendees.refund_request_deny')}
              </button>
              <button
                type="button"
                onClick={() => setDeciding('approve')}
                disabled={loading}
                className="h-10 flex-1 rounded bg-inverse text-sm font-semibold text-on-inverse transition-colors hover:bg-inverse-hover disabled:opacity-50"
              >
                {tx('attendees.refund_request_approve')}
              </button>
            </div>
          )}
        </div>
      )}

      <button
        type="button"
        onClick={handleResendTicket}
        disabled={loading}
        className="flex h-10 w-full items-center justify-center gap-2 rounded bg-inverse px-4 text-sm font-semibold text-on-inverse transition-colors hover:bg-inverse-hover disabled:opacity-50"
      >
        <Mail className="h-4 w-4" />
        {tx('attendees.resend_ticket_email')}
      </button>

      {confirmingRefund ? (
        <div className="rounded bg-danger-strong/[0.14] p-3">
          <p className="text-sm text-fg">{tx('attendees.refund_confirm')}</p>
          <div className="mt-3 flex gap-2">
            <button
              type="button"
              onClick={() => setConfirmingRefund(false)}
              disabled={loading}
              className="h-10 flex-1 rounded bg-surface-raised text-sm font-semibold text-fg-soft transition-colors hover:bg-surface-high hover:text-fg disabled:opacity-50"
            >
              {tx('actions.cancel')}
            </button>
            <button
              type="button"
              onClick={handleRefund}
              disabled={loading}
              className="h-10 flex-1 rounded bg-danger-strong text-sm font-semibold text-fg transition-colors hover:bg-danger-strong disabled:opacity-50"
            >
              {loading ? tx('event_tools.refunding') : tx('event_tools.confirm_refund')}
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setConfirmingRefund(true)}
          disabled={loading}
          className="flex h-10 w-full items-center justify-center gap-2 rounded bg-danger-strong px-4 text-sm font-semibold text-fg transition-colors hover:bg-danger-strong disabled:opacity-50"
        >
          <CreditCard className="h-4 w-4" />
          {tx('attendees.process_refund')}
        </button>
      )}
    </div>
  )
}

/**
 * "Email attendees": a message sent by Tikèm to every live ticket holder, one
 * email each, plus in-app and push for account holders (POST
 * /api/organizer/event-update, the same route as the app). It used to open a mailto:
 * with every buyer in To:, which showed each buyer everyone else's address and
 * broke on long lists.
 */
function EmailAttendeesSheet({
  open,
  onClose,
  eventId,
  recipients,
}: {
  open: boolean
  onClose: () => void
  eventId: string
  recipients: number
}) {
  const { t: tx } = useTranslation('organizer')
  const { t: tc } = useTranslation('comms')
  const { showToast } = useToast()
  const [message, setMessage] = useState('')
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const close = () => {
    if (sending) return
    setError(null)
    onClose()
  }

  const send = async () => {
    const text = message.trim()
    if (!text) {
      setError(tx('event_tools.compose_empty'))
      return
    }
    setSending(true)
    setError(null)
    try {
      const res = await fetch('/api/organizer/event-update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ eventId, message: text }),
      })
      const data = await res.json().catch(() => ({}))
      if (!res.ok) {
        // Refusals come back with a code (moderation, limits, a past event):
        // say it in the organizer's language, falling back to the server's words.
        const code = typeof data?.code === 'string' ? data.code : ''
        setError(
          code
            ? tc(`messageAttendees.errors.${code}`, { defaultValue: String(data?.error || tx('event_tools.generic_error')) })
            : String(data?.error || tx('event_tools.generic_error'))
        )
        return
      }
      showToast({
        type: Number(data?.failed) > 0 ? 'info' : 'success',
        title: tx('event_tools.compose_sent_title'),
        message: tx('event_tools.compose_sent_body', { sent: Number(data?.sent) || 0, failed: Number(data?.failed) || 0 }),
      })
      setMessage('')
      onClose()
    } catch {
      setError(tx('event_tools.generic_error'))
    } finally {
      setSending(false)
    }
  }

  return (
    <Drawer
      open={open}
      onClose={close}
      title={tx('event_tools.email_attendees')}
      size="md"
      footer={
        <div className="flex justify-end gap-3">
          <button
            type="button"
            onClick={close}
            className="rounded bg-surface-raised px-4 py-2.5 text-sm font-semibold text-fg-muted transition-colors hover:bg-surface-high focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            {tx('actions.cancel')}
          </button>
          <button
            type="button"
            onClick={send}
            disabled={sending || recipients === 0}
            className="inline-flex items-center gap-2 rounded bg-inverse px-4 py-2.5 text-sm font-semibold text-on-inverse transition-colors hover:bg-inverse-hover disabled:opacity-50 focus:outline-none focus-visible:ring-2 focus-visible:ring-brand-500"
          >
            <Send className="h-4 w-4" />
            {sending ? tx('event_tools.compose_sending') : tx('event_tools.compose_send', { count: recipients })}
          </button>
        </div>
      }
    >
      <div className="space-y-4 p-6">
        <p className="text-sm text-fg-muted">{tx('event_tools.compose_intro', { count: recipients })}</p>
        <label htmlFor="attendee-update" className="block text-xs text-fg-muted">
          {tx('event_tools.compose_label')}
        </label>
        <textarea
          id="attendee-update"
          value={message}
          onChange={(e) => setMessage(e.target.value.slice(0, 2000))}
          rows={8}
          placeholder={tx('event_tools.compose_placeholder')}
          className="w-full rounded bg-surface px-4 py-3 text-base sm:text-sm text-fg placeholder-fg-faint focus:outline-none focus:ring-2 focus:ring-brand-500/60"
        />
        <p className="text-right font-mono text-xs tabular-nums text-fg-subtle">{message.length} / 2000</p>
        {error && <p className="text-sm text-danger-soft">{error}</p>}
      </div>
    </Drawer>
  )
}

/** Family registration: this attendee is a child (lib/events/family). A quiet label, not a pill. */
function ChildTag() {
  const { t } = useTranslation('organizer')
  return <span className="ml-1.5 text-xs font-normal text-fg-muted">· {t('door.child', { defaultValue: 'Child' })}</span>
}
