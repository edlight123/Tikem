/**
 * The emails and in-app notices of a holder's own cancellation
 * (lib/tickets/selfCancel.ts): a receipt for the holder, a notice for the
 * organizer's event team. Copy: public/locales/<lang>/emails.json
 * `attendeeCancel.*` / `attendeeCancelOrganizer.*`. Best-effort throughout.
 */
import { adminDb } from '@/lib/firebase/admin'
import { sendEmail } from '@/lib/email'
import { renderEmail, eyebrow, bigFigure, title, eventRow, p, gap, rowsBlock, C } from '@/lib/email-kit/layout'
import { COMMON, formatEventWhen, formatMoney } from '@/lib/email-kit/i18n'
import { resolveEmailLang } from '@/lib/email-kit/recipient'
import { emailText } from '@/lib/email-kit/catalog'
import { eventInstantIso } from '@/lib/email-templates/reminder'

type Outcome = 'cancelled' | 'refunded' | 'queued' | 'review'

export async function sendSelfCancelEmails(input: {
  ticket: Record<string, any>
  event: Record<string, any> | null
  result: { outcome: Outcome; amount: number; currency: string | null; ticketId: string }
  buyer: { uid: string | null; email: string | null }
}): Promise<void> {
  const { ticket, event, result, buyer } = input
  const eventTitle = String(event?.title || '').replace(/[\r\n]+/g, ' ').trim()
  const eventId = String(event?.id || ticket.event_id || '')

  if (buyer.uid) {
    await adminDb
      .collection('users')
      .doc(buyer.uid)
      .collection('notifications')
      .add({
        type: 'ticket_cancelled',
        title: eventTitle || 'Ticket cancelled',
        message:
          result.amount > 0
            ? `Your ticket was cancelled. Refund: ${result.amount.toFixed(2)} ${result.currency || ''}`.trim()
            : 'Your ticket was cancelled.',
        eventId,
        ticketId: result.ticketId,
        isRead: false,
        createdAt: new Date(),
      })
      .catch(() => undefined)
  }

  if (buyer.email) {
    try {
      const lang = await resolveEmailLang({ userId: buyer.uid, email: buyer.email, event })
      const t = emailText(lang)
      const k = (key: string) => `attendeeCancel.${key}`
      const name = eventTitle || t(k('fallbackTitle'))
      const when = formatEventWhen(eventInstantIso(event?.start_datetime), lang, event)
      const money = result.amount > 0 && result.currency ? formatMoney(result.amount, result.currency, lang) : null
      const body =
        result.outcome === 'review'
          ? t(k('review'), { amount: money || '' })
          : result.outcome === 'queued'
            ? t(k('queued'), { amount: money || '' })
            : money
              ? t(k('refunded'), { amount: money })
              : t(k('noRefund'))
      const html = renderEmail({
        lang,
        title: t(k('headline'), { event: name }),
        preheader: money ? t(k('preheaderRefund'), { amount: money }) : t(k('preheader')),
        status: { label: t(k('status')), tone: 'teal' },
        footer: 'attendee',
        blocks: [
          eyebrow(t(k('eyebrow')), 'teal'),
          money
            ? bigFigure(money.slice(0, money.lastIndexOf(' ')), money.slice(money.lastIndexOf(' ') + 1), t(k('caption')))
            : title(t(k('headline'), { event: name }), 34),
          gap(32),
          eventRow(String(event?.banner_image_url || '').trim() || null, name, when?.line),
          gap(28),
          p(body),
          rowsBlock([{ label: COMMON[lang].reference, value: String(result.ticketId).slice(0, 12).toUpperCase(), mono: true }]),
          gap(20),
          p(t(k('note')), C.text3),
        ],
      })
      await sendEmail({ to: buyer.email, subject: t(k('subject'), { event: name }), html })
    } catch (e: any) {
      console.error('[self-cancel] holder email failed', { ticketId: result.ticketId, message: e?.message })
    }
  }

  // The organizer's event team (owner, admins, managers), each in their language.
  const organizerId = String(event?.organizer_id || '')
  if (!organizerId) return
  try {
    const { resolveOrgRecipients } = await import('@/lib/notifications/orgRecipients')
    const recipients = await resolveOrgRecipients({
      orgId: organizerId,
      kind: 'event_ops',
      eventId,
      excludeUserIds: [ticket.user_id, ticket.attendee_id],
    })
    await Promise.all(
      recipients.map(async (uid: string) => {
        try {
          const snap = await adminDb.collection('users').doc(uid).get()
          const person = snap.exists ? ((snap.data() as any) ?? {}) : null
          await adminDb
            .collection('users')
            .doc(uid)
            .collection('notifications')
            .add({
              type: 'attendee_cancelled',
              title: eventTitle || 'Ticket cancelled',
              message: `${String(ticket.attendee_name || 'An attendee')} cancelled a ticket. The seat is back on sale.`,
              eventId,
              ticketId: result.ticketId,
              isRead: false,
              createdAt: new Date(),
            })
            .catch(() => undefined)
          if (!person?.email) return
          const lang = await resolveEmailLang({ explicit: person.language, event })
          const t = emailText(lang)
          const k = (key: string) => `attendeeCancelOrganizer.${key}`
          const name = eventTitle || t(k('fallbackTitle'))
          const money = result.amount > 0 && result.currency ? formatMoney(result.amount, result.currency, lang) : null
          const html = renderEmail({
            lang,
            title: t(k('headline'), { event: name }),
            preheader: t(k('preheader')),
            status: { label: t(k('status')), tone: 'teal' },
            footer: 'organizer',
            blocks: [
              eyebrow(t(k('eyebrow')), 'teal'),
              title(t(k('headline'), { event: name }), 30),
              gap(24),
              p(t(k('body'), { name: String(ticket.attendee_name || '').trim() || '—', tier: String(ticket.tier_name || ticket.ticket_type || '').trim() || '—' })),
              p(money ? t(k('refunded'), { amount: money }) : t(k('noRefund'))),
              rowsBlock([{ label: COMMON[lang].reference, value: String(result.ticketId).slice(0, 12).toUpperCase(), mono: true }]),
              gap(20),
              p(t(k('note')), C.text3),
            ],
          })
          await sendEmail({ to: person.email, subject: t(k('subject'), { event: name }), html })
        } catch (e: any) {
          console.error('[self-cancel] organizer notice failed', { uid, message: e?.message })
        }
      })
    )
  } catch (e: any) {
    console.error('[self-cancel] organizer recipients failed', { message: e?.message })
  }
}
