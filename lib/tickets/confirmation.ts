// One place that DELIVERS a ticket to the person who bought it.
//
// Before this module, delivery was copy-pasted into every fulfillment path — and the
// free/RSVP path (app/api/tickets/claim-free) simply had no copy at all, so attendees
// of free events received nothing: no email, no QR, nothing to show at the door.
//
// Everything here is best-effort by construction. A ticket that exists is a ticket the
// buyer owns; a mail provider outage must never fail an order or a webhook.

import { googleCalendarUrl } from '@/lib/tickets/calendar-link'
import { generateTicketQRCodeBuffer } from '@/lib/qrcode'
import { sendEmail, getTicketConfirmationEmail, emailSubjects, TICKET_QR_CID } from '@/lib/email'
import { formatEventWhen } from '@/lib/email-kit/i18n'
import { formatEventClock, hhmmTo12, isHaitiEvent } from '@/lib/datetime/eventClock'
import { eventZone } from '@/lib/home/feed'
import { resolveEmailLang } from '@/lib/email-kit/recipient'
import { sendSms, getTicketConfirmationSms } from '@/lib/sms'
import { sendWhatsAppMessage, getTicketConfirmationWhatsApp } from '@/lib/whatsapp'
import { guestTicketUrl, isValidPhone, normalizePhone } from '@/lib/guest/identity'
import { receiptPath, type ReceiptModel } from '@/lib/receipts/receipt'
import { appUrl as publicAppUrl } from '@/lib/email-kit/layout'

export interface ConfirmationRecipient {
  /** Resolved server-side FROM THE ORDER — never from a request body. */
  email: string | null | undefined
  name?: string | null
  phone?: string | null
  isGuest?: boolean
  /** The buyer's account, when they have one: their language comes from it. */
  userId?: string | null
}

export interface ConfirmationEvent {
  title?: string | null
  start_datetime?: string | null
  venue_name?: string | null
  city?: string | null
  country?: string | null
  timezone?: string | null
  /** The flyer, shown as the email's hero. */
  banner_image_url?: string | null
  doors_open_time?: string | null
}

export interface SendTicketConfirmationResult {
  emailSent: boolean
  smsSent: boolean
  whatsappSent: boolean
}

/** The doors time as the ticket shows it: "8:00 PM" for Haiti, else as typed. */
function doorsClock(event: ConfirmationEvent | null, lang: 'en' | 'fr' | 'ht'): string | undefined {
  const raw = String(event?.doors_open_time || '').trim()
  if (!raw) return undefined
  if (/^\d{4}-\d{2}-\d{2}T/.test(raw)) return formatEventWhen(raw, lang, event)?.time || undefined
  return isHaitiEvent(event) ? hhmmTo12(raw) : raw
}

/** "Saturday, June 21 · 8:00 PM" on the EVENT's clock (the server runs in UTC). */
function formatShortEventDate(value: unknown, event?: ConfirmationEvent | null): string {
  const date = value ? new Date(String(value)) : null
  if (!date || Number.isNaN(date.getTime())) return 'TBA'
  const zone = eventZone(event || null)
  const day = date.toLocaleDateString('en-US', { timeZone: zone, weekday: 'long', month: 'long', day: 'numeric' })
  return `${day} · ${formatEventClock(date, { zone, lang: 'en', haiti: isHaitiEvent(event) || undefined })}`
}

/**
 * Email + SMS/WhatsApp the buyer their ticket and its QR code.
 *
 * Channel policy:
 *   • email — always, when we have an address.
 *   • SMS — GUESTS with a phone number. They have no app to open, and in Haiti the
 *     phone is the address that actually reaches people.
 *   • WhatsApp — account holders with a phone, exactly as the paid paths did before.
 *     Account holders keep their existing channel; nobody gets double-messaged.
 */
export async function sendTicketConfirmation(params: {
  ticketId: string
  /** Payload encoded into the QR; defaults to the ticket id (what the scanner reads). */
  qrPayload?: string | null
  event: ConfirmationEvent | null
  recipient: ConfirmationRecipient
  quantity?: number
  tierName?: string | null
  ticketPrice?: number | null
  currency?: string | null
  /** Raw guest retrieval token — turns every link in the message into their own ticket page. */
  guestToken?: string | null
  /** The host approved a request for these tickets (approval lists): re-heads the email. */
  approved?: boolean
  /** Add-ons bought with the order, labelled ("T-shirt (M) × 2"), for the receipt. */
  addOns?: string[]
  /** The paid order's receipt (lib/receipts): full receipt block + a link to the printable receipt. */
  receipt?: ReceiptModel | null
  logPrefix?: string
}): Promise<SendTicketConfirmationResult> {
  const logPrefix = params.logPrefix || '[confirmation]'
  const result: SendTicketConfirmationResult = { emailSent: false, smsSent: false, whatsappSent: false }

  const eventTitle = String(params.event?.title || 'your event')
  const venue = [params.event?.venue_name, params.event?.city].filter(Boolean).join(', ')
  const quantity = Math.max(1, Number(params.quantity || 1))
  const guestUrl = params.guestToken ? guestTicketUrl(params.guestToken) : null

  // The QR rides along as an inline attachment (cid:). Gmail strips data: images,
  // so the old data-URL QR only ever rendered in Apple Mail.
  let qrPng: Buffer | null = null
  try {
    qrPng = await generateTicketQRCodeBuffer(String(params.qrPayload || params.ticketId))
  } catch (err) {
    // The email still ships with the human-readable ticket code, which the door can key in.
    console.error(`${logPrefix} failed to generate QR code`, (err as any)?.message)
  }

  if (params.recipient.email) {
    try {
      // A Haiti event's ticket is in French whatever the buyer's language
      // (owner, 2026-11-25); everywhere else the buyer's own language.
      const lang = isHaitiEvent(params.event)
        ? 'fr'
        : await resolveEmailLang({
            userId: params.recipient.isGuest ? null : params.recipient.userId,
            email: params.recipient.isGuest ? null : params.recipient.email,
            event: params.event,
          })
      const when = formatEventWhen(params.event?.start_datetime, lang, params.event)
      const poster = String(params.event?.banner_image_url || '').trim() || null
      const guestNote = {
        en: 'This private link is your ticket, so keep this email. You can create a Tikèm account from that page to keep your tickets in the app.',
        fr: "Ce lien privé est votre billet : gardez cet e-mail. Depuis cette page, vous pouvez créer un compte Tikèm pour garder vos billets dans l'application.",
        ht: 'Lyen prive sa a se tikè ou, kidonk kenbe imèl sa a. Sou paj sa a, ou ka kreye yon kont Tikèm pou kenbe tikè ou yo nan app la.',
      }[lang]
      const sent = await sendEmail({
        to: params.recipient.email,
        subject: params.approved
          ? emailSubjects.requestApproved(lang, eventTitle)
          : emailSubjects.ticketConfirmation(lang, eventTitle, quantity),
        html: getTicketConfirmationEmail({
          lang,
          attendeeName: params.recipient.name || '',
          eventTitle,
          eventDate: when ? when.line : '',
          eventVenue: venue,
          ticketId: String(params.ticketId),
          qrCodeDataURL: qrPng ? `cid:${TICKET_QR_CID}` : undefined,
          ticketTier: params.tierName || undefined,
          ticketPrice: params.ticketPrice ?? undefined,
          currency: params.currency || undefined,
          quantity,
          posterUrl: poster,
          doorsTime: doorsClock(params.event, lang),
          approved: params.approved === true,
          ...(params.addOns && params.addOns.length > 0 ? { addOns: params.addOns } : {}),
          ...(params.receipt
            ? { receipt: params.receipt, receiptUrl: `${publicAppUrl()}${receiptPath(params.receipt.orderId, { lang })}` }
            : {}),
          ...(guestUrl ? { ticketsUrl: guestUrl, ticketsUrlNote: guestNote } : {}),
          // An account's tickets page when the order has several: the email carries only the first QR.
          ...(!guestUrl && quantity > 1 ? { allTicketsCount: quantity } : {}),
          ...(googleCalendarUrl(params.event as any) ? { calendarUrl: googleCalendarUrl(params.event as any) as string } : {}),
          // Cancel lives on the ticket page: a guest's signed page, or the account's ticket page.
          cancelUrl: guestUrl || `${publicAppUrl()}/tickets/${encodeURIComponent(String(params.ticketId))}`,
        }),
        attachments: qrPng
          ? [{ filename: 'ticket-qr.png', content: qrPng.toString('base64'), contentType: 'image/png', contentId: TICKET_QR_CID }]
          : undefined,
      })
      result.emailSent = Boolean(sent?.success)
      if (!sent?.success) {
        console.warn(`${logPrefix} confirmation email not delivered`, { code: sent?.code, error: sent?.error })
      }
    } catch (err) {
      console.error(`${logPrefix} failed to send confirmation email`, (err as any)?.message)
    }
  } else {
    console.warn(`${logPrefix} no email address on the order — skipping confirmation email`, {
      ticketId: params.ticketId,
    })
  }

  const phone = normalizePhone(params.recipient.phone || '')
  if (phone && isValidPhone(phone)) {
    if (params.recipient.isGuest) {
      try {
        // Without an account the link IS the ticket, so only send when we have one.
        const smsUrl = guestUrl
        if (smsUrl) {
          const sms = await sendSms({
            to: phone,
            message: getTicketConfirmationSms({
              eventTitle,
              eventDate: formatShortEventDate(params.event?.start_datetime, params.event),
              ticketUrl: smsUrl,
              quantity,
            }),
          })
          result.smsSent = Boolean((sms as any)?.success)
        }
      } catch (err) {
        console.error(`${logPrefix} failed to send confirmation SMS`, (err as any)?.message)
      }
    } else {
      try {
        await sendWhatsAppMessage({
          to: phone,
          message: getTicketConfirmationWhatsApp(
            params.recipient.name || 'Guest',
            eventTitle,
            formatShortEventDate(params.event?.start_datetime, params.event),
            venue,
            String(params.ticketId)
          ),
        })
        result.whatsappSent = true
      } catch (err) {
        console.error(`${logPrefix} failed to send WhatsApp confirmation`, (err as any)?.message)
      }
    }
  }

  return result
}
