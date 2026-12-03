'use client'

import { usePosterAlt } from '@/lib/usePosterAlt'
import { useTranslation } from 'react-i18next'
import { format } from 'date-fns'
// Event times print at the venue's wall clock (its zone), not the viewer's.
import { wallClock } from '@/lib/home/format'
import { eventZone } from '@/lib/home/feed'
import { zoneAbbr } from '@/lib/events/zonedTime'
import { ArrowLeft, Calendar, MapPin, User, Clock, Sparkles, CheckCircle2 } from 'lucide-react'
import Link from 'next/link'
import Image from 'next/image'
import { StatusChip } from '@/components/ui/kit'
import QRCodeDisplay from './QRCodeDisplay'
import TicketActions, { type PendingTransferInfo } from './TicketActions'
import AddToWalletButton from '@/components/AddToWalletButton'
import RefundRequestAction from '@/components/tickets/RefundRequestAction'
import CancelTicketAction from '@/components/tickets/CancelTicketAction'
import { isLiveTicketStatus } from '@/lib/tickets/status'
import TicketAddOns from '@/components/tickets/TicketAddOns'

interface TicketDetailContentProps {
  ticket: any
  event: any
  user: any
  pendingTransfer?: PendingTransferInfo | null
}

export default function TicketDetailContent({ ticket, event, user, pendingTransfer = null }: TicketDetailContentProps) {
  const { t } = useTranslation('tickets')
  const { t: tc } = useTranslation('common')
  // A paid order has a receipt (P1-28); the route checks the viewer is the buyer.
  const receiptOrderId = Number(ticket?.charged_amount ?? ticket?.price_paid ?? 0) > 0 ? String(ticket?.payment_id || '') : ''

  const cleanTitle = (event?.title || '').replace(/^\[[^\]]*\]\s*/, '')
  const posterAlt = usePosterAlt()

  const getStatusBadge = () => {
    if (ticket.checked_in_at) {
      return (
        <StatusChip tone="neutral" className="!text-sm">
          {t('detail.status.used')}
        </StatusChip>
      )
    }

    const status = String(ticket.status || '').toLowerCase()

    if (status === 'active' || status === 'valid') {
      return (
        <StatusChip tone="success" className="!text-sm">
          {t('detail.status.valid')}
        </StatusChip>
      )
    }

    // Map known statuses to friendly labels; fall back to a safe generic
    // label so internal enum strings are never shown to the user.
    const statusLabels: Record<string, string> = {
      used: t('detail.status.used'),
      transferred: t('status.transferred'),
      cancelled: t('status.cancelled'),
      canceled: t('status.cancelled'),
      refunded: ticket.cancelled_by_attendee ? t('status.cancelled') : 'Refunded',
      expired: 'Expired',
      pending: 'Pending',
    }

    return (
      <StatusChip tone="neutral" className="!text-sm">
        {statusLabels[status] || 'Inactive'}
      </StatusChip>
    )
  }

  return (
    <>
      {/* Back Button */}
      <Link 
        href="/tickets"
        className="inline-flex items-center gap-2 text-fg-muted hover:text-fg mb-6 transition-colors"
      >
        <ArrowLeft className="w-4 h-4" />
        <span>{t('detail.back')}</span>
      </Link>

      {/* Main Content Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 sm:gap-6">
        {/* Left Column - QR & Actions */}
        <div className="space-y-4 sm:space-y-6">
          {/* QR Code Card */}
          <div className="bg-surface rounded-2xl p-4 sm:p-6 lg:p-8 flex flex-col items-center">
            <div className="flex items-center justify-between w-full mb-4">
              {getStatusBadge()}
            </div>

            {isLiveTicketStatus(ticket.status) || ticket.checked_in_at ? (
              <div className="mb-6 text-center w-full">
                <p className="label-mono text-eyebrow text-fg-muted uppercase mb-2">
                  {t('detail.ticket_code')}
                </p>
                <div className="flex justify-center">
                  {/* The ticket's CURRENT code: after a transfer it is a signed
                      payload (lib/tickets/qr.ts) and the bare id is refused. */}
                  <QRCodeDisplay
                    value={String(ticket.qr_code_data || ticket.qr_code || ticket.id)}
                    size={280}
                  />
                </div>
              </div>
            ) : (
              // A cancelled or refunded ticket is not a pass: no QR, no PDF, no wallet.
              <div className="mb-6 w-full rounded bg-surface-raised p-6 text-center">
                <p className="text-sm font-semibold text-fg-muted">
                  {t('detail.not_valid', { defaultValue: 'This ticket is no longer valid.' })}
                </p>
              </div>
            )}

            {ticket.checked_in_at && (
              <div className="w-full rounded-xl bg-success-strong/10 p-3 sm:p-4 mb-4">
                <p className="text-xs sm:text-sm font-semibold text-success-soft text-center">
                  {t('detail.checked_in')} {t('detail.checked_in_at', { 
                    time: format(new Date(ticket.checked_in_at), 'MMM d, yyyy • h:mm a') 
                  })}
                </p>
              </div>
            )}

            {/* Action Buttons */}
            <div className="w-full space-y-3">
              {isLiveTicketStatus(ticket.status) && (
                <AddToWalletButton
                  ticket={ticket}
                  event={event}
                />
              )}
              
              <TicketActions 
                ticketId={ticket.id}
                ticketStatus={ticket.status}
                checkedIn={!!ticket.checked_in_at}
                eventTitle={event.title}
                pendingTransfer={pendingTransfer}
              />

              {/* The holder's own cancellation under the refund policy (lib/tickets/selfCancel.ts). */}
              {isLiveTicketStatus(ticket.status) && !ticket.checked_in_at && ticket.checked_in !== true && (
                <CancelTicketAction ticketId={ticket.id} timeZone={eventZone(event)} />
              )}

              {/* Low-emphasis by design: a request, reviewed by people. */}
              <RefundRequestAction
                ticketId={ticket.id}
                refundStatus={ticket.refund_status}
                eligible={isLiveTicketStatus(ticket.status) && !ticket.checked_in_at && ticket.checked_in !== true}
                eventStartIso={event.start_datetime || event.date || null}
              />

              {receiptOrderId ? (
                <a
                  href={`/receipts/${encodeURIComponent(receiptOrderId)}`}
                  target="_blank"
                  rel="noopener"
                  className="flex h-10 w-full items-center justify-center rounded bg-surface px-4 text-sm font-semibold text-fg-soft transition-colors hover:bg-surface-high hover:text-fg"
                >
                  {tc('receipts.view_receipt')}
                </a>
              ) : null}
            </div>
          </div>
        </div>

        {/* Right Column - Event Details */}
        <div className="space-y-4 sm:space-y-6">
          {/* Event Banner Card */}
          <div className="bg-surface rounded-2xl overflow-hidden">
            {event.banner_image_url ? (
              <div className="relative w-full h-40 sm:h-48">
                <Image
                  src={event.banner_image_url}
                  alt={posterAlt({ ...event, title: cleanTitle })}
                  fill
                  sizes="(max-width: 640px) 100vw, 50vw"
                  className="object-cover"
                  unoptimized
                />
              </div>
            ) : (
              <div className="relative w-full h-40 sm:h-48 bg-surface-raised-solid flex items-center justify-center">
                <span className="font-display italic text-5xl text-logo-cream">T</span>
              </div>
            )}
            
            <div className="p-4 sm:p-6">
              <h1 className="font-display italic text-2xl sm:text-3xl text-fg mb-2">{cleanTitle}</h1>
              <a
                href={`/events/${event.id}`}
                className="text-sm text-brand-300 hover:text-brand-300 font-medium inline-flex items-center gap-1"
              >
                {t('detail.view_event')} →
              </a>

              <div className="space-y-3 mt-6">
                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0">
                    <Calendar className="w-5 h-5 text-fg-subtle" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="label-mono text-eyebrow text-fg-muted uppercase mb-1.5">
                      {t('detail.date')}
                    </p>
                    <p className="label-mono text-fg text-meta">
                      {format(wallClock(event.start_datetime || event.date, eventZone(event)), 'MMM d, yyyy')}
                    </p>
                    <p className="label-mono text-meta text-fg-muted">
                      {format(wallClock(event.start_datetime || event.date, eventZone(event)), 'h:mm a')}
                      {(() => {
                        const z = zoneAbbr(eventZone(event), 'en-US', event.start_datetime || event.date)
                        return z ? ` ${z}` : ''
                      })()}
                    </p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0">
                    <MapPin className="w-5 h-5 text-fg-subtle" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="label-mono text-eyebrow text-fg-muted uppercase mb-1.5">
                      {t('detail.venue')}
                    </p>
                    <p className="label-mono text-fg text-meta">
                      {event.venue_name || event.location}
                    </p>
                    <p className="label-mono text-meta text-fg-muted">{event.commune}, {event.city}</p>
                    <div className="flex gap-2 mt-2">
                      <a
                        href={`https://maps.apple.com/?q=${encodeURIComponent(event.address || `${event.venue_name || event.location}, ${event.commune}, ${event.city}`)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-brand-300 hover:text-brand-300 font-medium flex items-center gap-1"
                      >
                        <MapPin className="w-3 h-3" />
                        {t('detail.apple_maps')}
                      </a>
                      <span className="text-fg-muted">|</span>
                      <a
                        href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(event.address || `${event.venue_name || event.location}, ${event.commune}, ${event.city}`)}`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="text-xs text-brand-300 hover:text-brand-300 font-medium flex items-center gap-1"
                      >
                        <MapPin className="w-3 h-3" />
                        {t('detail.google_maps')}
                      </a>
                    </div>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0">
                    <User className="w-5 h-5 text-fg-subtle" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="label-mono text-eyebrow text-fg-muted uppercase mb-1.5">
                      {t('detail.attendee')}
                    </p>
                    <p className="font-bold text-fg text-sm">{user.full_name || user.email}</p>
                  </div>
                </div>

                <div className="flex items-start gap-3">
                  <div className="w-10 h-10 rounded-lg flex items-center justify-center flex-shrink-0">
                    <Clock className="w-5 h-5 text-fg-subtle" />
                  </div>
                  <div className="flex-1 min-w-0">
                    <p className="label-mono text-eyebrow text-fg-muted uppercase mb-1.5">
                      {t('detail.purchased')}
                    </p>
                    <p className="label-mono text-fg text-meta">
                      {format(new Date(ticket.purchased_at), 'MMM d, yyyy')}
                    </p>
                    <p className="label-mono text-meta text-fg-muted">
                      {format(new Date(ticket.purchased_at), 'h:mm a')}
                    </p>
                  </div>
                </div>
              </div>
            </div>
          </div>

          {/* Add-ons bought with the order (on its first ticket). */}
          <TicketAddOns ticket={ticket} />

          {/* Instructions Card */}
          <div className="bg-surface rounded-2xl p-4 sm:p-6">
            <div className="flex items-start gap-3 mb-3 sm:mb-4">
              <div className="w-8 h-8 sm:w-10 sm:h-10 bg-surface-raised rounded flex items-center justify-center flex-shrink-0">
                <Sparkles className="w-4 h-4 sm:w-5 sm:h-5 text-fg" />
              </div>
              <div>
                <h3 className="font-display italic lowercase !text-section !leading-none text-fg mb-1.5">
                  {t('detail.how_to_use_title')}
                </h3>
                <p className="text-xs sm:text-sm text-fg-muted">{t('detail.how_to_use_subtitle')}</p>
              </div>
            </div>
            <ul className="space-y-2 text-xs sm:text-sm text-fg-muted">
              <li className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 mt-0.5 flex-shrink-0 text-fg-subtle" />
                <span>{t('detail.how_to_use_steps.show_qr')}</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 mt-0.5 flex-shrink-0 text-fg-subtle" />
                <span>{t('detail.how_to_use_steps.save_wallet')}</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 mt-0.5 flex-shrink-0 text-fg-subtle" />
                <span>{t('detail.how_to_use_steps.one_entry')}</span>
              </li>
              <li className="flex items-start gap-2">
                <CheckCircle2 className="w-4 h-4 mt-0.5 flex-shrink-0 text-fg-subtle" />
                <span>{t('detail.how_to_use_steps.digital_print')}</span>
              </li>
            </ul>
          </div>
        </div>
      </div>
    </>
  )
}
