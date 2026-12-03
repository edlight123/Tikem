/**
 * The emails and in-app notices of a holder's own cancellation
 * (lib/tickets/selfCancel.ts): a receipt for the holder, a notice for the
 * organizer's event team. Tikèm's email kit, in en / fr / ht. Best-effort
 * throughout.
 *
 * Honest per rail: a card refund "has been refunded"; a mobile-money refund
 * ('queued') is sent by hand by the Tikèm team; a review is decided by an
 * admin first. Nothing ever says "refunded" before money has moved.
 */
import { adminDb } from '@/lib/firebase/admin'
import { sendEmail } from '@/lib/email'
import { renderEmail, eyebrow, bigFigure, title, eventRow, p, gap, rowsBlock, C } from '@/lib/email-kit/layout'
import { COMMON, formatEventWhen, formatMoney, type EmailLang } from '@/lib/email-kit/i18n'
import { resolveEmailLang } from '@/lib/email-kit/recipient'
import { eventInstantIso } from '@/lib/email-templates/reminder'

type Outcome = 'cancelled' | 'refunded' | 'queued' | 'review'

type HolderText = {
  fallbackTitle: string
  subject: (e: string) => string
  status: string
  eyebrow: string
  headline: (e: string) => string
  preheader: string
  preheaderRefund: (a: string) => string
  caption: string
  captionManual: string
  refunded: (a: string) => string
  queued: (a: string) => string
  review: (a: string) => string
  noRefund: string
  free: string
  note: string
  notice: string
  noticeRefund: (a: string) => string
}

type OrganizerText = {
  fallbackTitle: string
  subject: (e: string) => string
  status: string
  eyebrow: string
  headline: (e: string) => string
  preheader: string
  body: (name: string, tier: string) => string
  refunded: (a: string) => string
  queued: (a: string) => string
  noRefund: string
  free: string
  note: string
  notice: (name: string) => string
}

export const SELF_CANCEL_TEXT: Record<EmailLang, { holder: HolderText; organizer: OrganizerText }> = {
  en: {
    holder: {
      fallbackTitle: 'your event',
      subject: (e) => `Ticket cancelled: ${e}`,
      status: 'Cancelled',
      eyebrow: 'You cancelled',
      headline: (e) => `Your ticket for ${e} is cancelled`,
      preheader: 'Your spot has been released.',
      preheaderRefund: (a) => `${a} is coming back to you.`,
      caption: 'back to your card',
      captionManual: 'sent back by the Tikèm team',
      refunded: (a) =>
        `${a} has been refunded to your card, under the event refund policy (the Tikèm service fee is not refunded). It can take 5 to 10 days to appear.`,
      queued: (a) =>
        `Your refund of ${a} is sent by hand by the Tikèm team to the account you paid with. Allow a few business days.`,
      review: (a) => `The Tikèm team is reviewing your refund of ${a} before it is sent. We will email you when it is decided.`,
      noRefund: 'No refund was due under the event refund policy. Your spot has been given back so someone else can go.',
      free: 'Your spot has been given back so someone else can go.',
      note: 'This ticket no longer admits entry. If anything looks wrong, write to us from the Help page.',
      notice: 'Your ticket was cancelled.',
      noticeRefund: (a) => `Your ticket was cancelled. Refund: ${a}.`,
    },
    organizer: {
      fallbackTitle: 'your event',
      subject: (e) => `An attendee cancelled: ${e}`,
      status: 'Cancelled',
      eyebrow: 'Cancellation',
      headline: (e) => `A ticket for ${e} was cancelled`,
      preheader: 'The seat is back on sale.',
      body: (name, tier) =>
        `${name} cancelled their ticket (${tier}) under your refund policy. The seat is back on sale, and your waitlist, if any, has been told.`,
      refunded: (a) => `${a} was refunded to them from this sale; the Tikèm service fee was kept.`,
      queued: (a) => `${a} will be refunded to them from this sale by the Tikèm team; the Tikèm service fee is kept.`,
      noRefund: 'No refund was due under your policy: you keep the sale.',
      free: 'It was a free ticket.',
      note: 'You can see every cancellation in your event orders.',
      notice: (name) => `${name} cancelled a ticket. The seat is back on sale.`,
    },
  },
  fr: {
    holder: {
      fallbackTitle: 'votre événement',
      subject: (e) => `Billet annulé : ${e}`,
      status: 'Annulé',
      eyebrow: 'Vous avez annulé',
      headline: (e) => `Votre billet pour ${e} est annulé`,
      preheader: 'Votre place a été libérée.',
      preheaderRefund: (a) => `${a} vous est remboursé.`,
      caption: 'remboursé sur votre carte',
      captionManual: "renvoyé par l'équipe Tikèm",
      refunded: (a) =>
        `${a} a été remboursé sur votre carte, selon la politique de remboursement de l'événement (les frais de service Tikèm ne sont pas remboursés). Comptez 5 à 10 jours pour le voir apparaître.`,
      queued: (a) =>
        `Votre remboursement de ${a} est envoyé manuellement par l'équipe Tikèm sur le compte utilisé pour payer. Comptez quelques jours ouvrables.`,
      review: (a) =>
        `L'équipe Tikèm vérifie votre remboursement de ${a} avant de l'envoyer. Nous vous écrirons dès qu'il est décidé.`,
      noRefund:
        "Aucun remboursement n'était dû selon la politique de l'événement. Votre place a été libérée pour quelqu'un d'autre.",
      free: "Votre place a été libérée pour quelqu'un d'autre.",
      note: "Ce billet ne donne plus accès à l'événement. Si quelque chose vous semble incorrect, écrivez-nous depuis la page Aide.",
      notice: 'Votre billet a été annulé.',
      noticeRefund: (a) => `Votre billet a été annulé. Remboursement : ${a}.`,
    },
    organizer: {
      fallbackTitle: 'votre événement',
      subject: (e) => `Un participant a annulé : ${e}`,
      status: 'Annulé',
      eyebrow: 'Annulation',
      headline: (e) => `Un billet pour ${e} a été annulé`,
      preheader: 'La place est de nouveau en vente.',
      body: (name, tier) =>
        `${name} a annulé son billet (${tier}) selon votre politique de remboursement. La place est de nouveau en vente et votre liste d'attente, s'il y en a une, a été prévenue.`,
      refunded: (a) => `${a} lui a été remboursé sur cette vente ; les frais de service Tikèm sont conservés.`,
      queued: (a) => `${a} lui sera remboursé sur cette vente par l'équipe Tikèm ; les frais de service Tikèm sont conservés.`,
      noRefund: 'Aucun remboursement n’était dû selon votre politique : vous gardez la vente.',
      free: "C'était un billet gratuit.",
      note: 'Vous retrouvez chaque annulation dans les commandes de votre événement.',
      notice: (name) => `${name} a annulé un billet. La place est de nouveau en vente.`,
    },
  },
  ht: {
    holder: {
      fallbackTitle: 'evènman ou an',
      subject: (e) => `Tikè anile: ${e}`,
      status: 'Anile',
      eyebrow: 'Ou anile',
      headline: (e) => `Tikè ou pou ${e} anile`,
      preheader: 'Plas ou a libere.',
      preheaderRefund: (a) => `${a} ap tounen ba ou.`,
      caption: 'tounen sou kat ou',
      captionManual: 'ekip Tikèm nan voye l ba ou',
      refunded: (a) =>
        `Nou ranbouse ${a} sou kat ou, dapre règ ranbousman evènman an (frè sèvis Tikèm nan pa ranbouse). Li ka pran 5 a 10 jou pou parèt.`,
      queued: (a) =>
        `Se ekip Tikèm nan ki voye ranbousman ${a} ou a alamen sou kont ou te peye a. Bay li kèk jou travay.`,
      review: (a) => `Ekip Tikèm nan ap verifye ranbousman ${a} ou a anvan yo voye l. N ap ekri ou lè yo deside.`,
      noRefund: 'Pa t gen ranbousman dapre règ evènman an. Plas ou a libere pou yon lòt moun ka vini.',
      free: 'Plas ou a libere pou yon lòt moun ka vini.',
      note: 'Tikè sa a pa bay aksè ankò. Si gen yon bagay ki pa kòrèk, ekri nou nan paj Èd la.',
      notice: 'Tikè ou a anile.',
      noticeRefund: (a) => `Tikè ou a anile. Ranbousman: ${a}.`,
    },
    organizer: {
      fallbackTitle: 'evènman ou an',
      subject: (e) => `Yon moun anile: ${e}`,
      status: 'Anile',
      eyebrow: 'Anilasyon',
      headline: (e) => `Yo anile yon tikè pou ${e}`,
      preheader: 'Plas la retounen an vant.',
      body: (name, tier) =>
        `${name} anile tikè li (${tier}) dapre règ ranbousman ou. Plas la retounen an vant, epi lis datant ou, si genyen, resevwa nouvèl la.`,
      refunded: (a) => `Yo ranbouse l ${a} sou vant sa a; frè sèvis Tikèm nan rete.`,
      queued: (a) => `Ekip Tikèm nan ap ranbouse l ${a} sou vant sa a; frè sèvis Tikèm nan rete.`,
      noRefund: 'Pa t gen ranbousman dapre règ ou: ou kenbe vant lan.',
      free: 'Se te yon tikè gratis.',
      note: 'Ou ka wè chak anilasyon nan kòmand evènman ou an.',
      notice: (name) => `${name} anile yon tikè. Plas la retounen an vant.`,
    },
  },
}

const oneLine = (v: unknown) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim()

export async function sendSelfCancelEmails(input: {
  ticket: Record<string, any>
  event: Record<string, any> | null
  result: { outcome: Outcome; amount: number; currency: string | null; ticketId: string }
  buyer: { uid: string | null; email: string | null }
}): Promise<void> {
  const { ticket, event, result, buyer } = input
  const eventTitle = oneLine(event?.title)
  const eventId = String(event?.id || ticket.event_id || '')
  const isFree = result.outcome === 'cancelled'

  if (buyer.uid || buyer.email) {
    const lang = await resolveEmailLang({ userId: buyer.uid, email: buyer.email, event })
    const T = SELF_CANCEL_TEXT[lang].holder
    const money = result.amount > 0 && result.currency ? formatMoney(result.amount, result.currency, lang) : null

    if (buyer.uid) {
      await adminDb
        .collection('users')
        .doc(buyer.uid)
        .collection('notifications')
        .add({
          type: 'ticket_cancelled',
          title: eventTitle || T.fallbackTitle,
          message: money ? T.noticeRefund(money) : T.notice,
          eventId,
          ticketId: result.ticketId,
          isRead: false,
          createdAt: new Date(),
        })
        .catch(() => undefined)
    }

    if (buyer.email) {
      try {
        const name = eventTitle || T.fallbackTitle
        const when = formatEventWhen(eventInstantIso(event?.start_datetime), lang, event)
        const body =
          result.outcome === 'review'
            ? T.review(money || '')
            : result.outcome === 'queued'
              ? T.queued(money || '')
              : money
                ? T.refunded(money)
                : isFree
                  ? T.free
                  : T.noRefund
        const split = money ? money.lastIndexOf(' ') : -1
        const html = renderEmail({
          lang,
          title: T.headline(name),
          preheader: money ? T.preheaderRefund(money) : T.preheader,
          status: { label: T.status, tone: 'grey' },
          footer: 'attendee',
          blocks: [
            eyebrow(T.eyebrow, 'grey'),
            money && result.outcome === 'refunded'
              ? bigFigure(money.slice(0, split), money.slice(split + 1), T.caption)
              : money && result.outcome === 'queued'
                ? bigFigure(money.slice(0, split), money.slice(split + 1), T.captionManual)
                : title(T.headline(name), 34),
            gap(32),
            eventRow(String(event?.banner_image_url || '').trim() || null, name, when?.line),
            gap(28),
            p(body),
            rowsBlock([{ label: COMMON[lang].reference, value: String(result.ticketId).slice(0, 12).toUpperCase(), mono: true }]),
            gap(20),
            p(T.note, C.text3),
          ],
        })
        await sendEmail({ to: buyer.email, subject: T.subject(name), html })
      } catch (e: any) {
        console.error('[self-cancel] holder email failed', { ticketId: result.ticketId, message: e?.message })
      }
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
    const holderName = oneLine(ticket.attendee_name) || '—'
    await Promise.all(
      recipients.map(async (uid: string) => {
        try {
          const snap = await adminDb.collection('users').doc(uid).get()
          const person = snap.exists ? ((snap.data() as any) ?? {}) : null
          const lang = await resolveEmailLang({ explicit: person?.language, event })
          const T = SELF_CANCEL_TEXT[lang].organizer
          await adminDb
            .collection('users')
            .doc(uid)
            .collection('notifications')
            .add({
              type: 'attendee_cancelled',
              title: eventTitle || T.fallbackTitle,
              message: T.notice(holderName),
              eventId,
              ticketId: result.ticketId,
              isRead: false,
              createdAt: new Date(),
            })
            .catch(() => undefined)
          if (!person?.email) return
          const name = eventTitle || T.fallbackTitle
          const money = result.amount > 0 && result.currency ? formatMoney(result.amount, result.currency, lang) : null
          const moneyLine = isFree
            ? T.free
            : money && result.outcome === 'refunded'
              ? T.refunded(money)
              : money
                ? T.queued(money)
                : T.noRefund
          const html = renderEmail({
            lang,
            title: T.headline(name),
            preheader: T.preheader,
            status: { label: T.status, tone: 'grey' },
            footer: 'organizer',
            blocks: [
              eyebrow(T.eyebrow, 'grey'),
              title(T.headline(name), 30),
              gap(24),
              p(T.body(holderName, oneLine(ticket.tier_name || ticket.ticket_type) || '—')),
              p(moneyLine),
              rowsBlock([{ label: COMMON[lang].reference, value: String(result.ticketId).slice(0, 12).toUpperCase(), mono: true }]),
              gap(20),
              p(T.note, C.text3),
            ],
          })
          await sendEmail({ to: person.email, subject: T.subject(name), html })
        } catch (e: any) {
          console.error('[self-cancel] organizer notice failed', { uid, message: e?.message })
        }
      })
    )
  } catch (e: any) {
    console.error('[self-cancel] organizer recipients failed', { message: e?.message })
  }
}
