/**
 * Draw notifications (docs/specs/draws-and-bonus-entries.md).
 *
 * In-app rows go through `createNotification` (lib/notifications/helpers) and
 * push DIRECTLY through `sendPushNotification`, the same split as
 * lib/notifications/attend-requests (never the same-named wrappers in
 * lib/notification-triggers: they write a second in-app row).
 *
 * All transactional (about the person's own entry), so none waits for quiet
 * hours or a marketing opt-out. Winners also get an email: a 3-hour window is
 * too short to rely on push alone.
 */

import { adminDb } from '@/lib/firebase/admin'
import { createNotification } from '@/lib/notifications/helpers'
import { normalizeLang, type EmailLang } from '@/lib/email-kit/i18n'
import { formatEventDateTime } from '@/lib/datetime/eventClock'
import * as kit from '@/lib/email-kit/layout'

type Copy = { title: string; body: string }

async function userLang(uid: string): Promise<EmailLang> {
  try {
    const snap = await adminDb.collection('users').doc(uid).get()
    return normalizeLang(snap.exists ? snap.data()?.language : null) || 'en'
  } catch {
    return 'en'
  }
}

async function deliver(uid: string, type: any, copy: Copy, url: string, metadata: Record<string, any>) {
  try {
    await createNotification(uid, type, copy.title, copy.body, url, metadata)
  } catch (error) {
    console.error('[draws] in-app notification failed', (error as any)?.message)
  }
  try {
    const { sendPushNotification } = await import('@/lib/notification-triggers')
    await sendPushNotification(uid, copy.title, copy.body, url, { type, ...metadata })
  } catch (error) {
    console.error('[draws] push failed', (error as any)?.message)
  }
}

/** "Sat 3:40 PM" on the event's clock (12-hour for Haiti, any language). */
export function confirmByLabel(confirmBy: string, event: any, lang: EmailLang): string {
  return formatEventDateTime(confirmBy, event, lang, { weekday: 'short', hour: 'numeric', minute: '2-digit' })
}

const eventTitleOf = (event: any) => String(event?.title || '').replace(/[\r\n]+/g, ' ').trim()

export function selectedCopy(lang: EmailLang, eventTitle: string, by: string): Copy {
  return {
    en: { title: `You were picked: ${eventTitle}`, body: `Confirm your spot by ${by} or it goes to someone else.` },
    fr: { title: `Vous avez été tiré au sort : ${eventTitle}`, body: `Confirmez votre place avant ${by}, sinon elle ira à quelqu'un d'autre.` },
    ht: { title: `Yo chwazi w: ${eventTitle}`, body: `Konfime plas ou anvan ${by}, sinon l ap ale bay yon lòt moun.` },
  }[lang]
}

export function confirmedCopy(lang: EmailLang, eventTitle: string, quantity: number): Copy {
  const many = quantity > 1
  return {
    en: { title: `You're in: ${eventTitle}`, body: many ? `Spot confirmed. Your ${quantity} tickets are ready.` : 'Spot confirmed. Your ticket is ready.' },
    fr: { title: `C'est confirmé : ${eventTitle}`, body: many ? `Place confirmée. Vos ${quantity} billets sont prêts.` : 'Place confirmée. Votre billet est prêt.' },
    ht: { title: `Ou anndan: ${eventTitle}`, body: many ? `Plas ou konfime. ${quantity} tikè ou yo pare.` : 'Plas ou konfime. Tikè ou pare.' },
  }[lang]
}

export function expiredCopy(lang: EmailLang, eventTitle: string): Copy {
  return {
    en: { title: `Spot released: ${eventTitle}`, body: 'Your confirmation time ran out, so the spot went back into the draw.' },
    fr: { title: `Place libérée : ${eventTitle}`, body: "Le délai de confirmation est passé : la place est retournée au tirage." },
    ht: { title: `Plas la libere: ${eventTitle}`, body: 'Tan pou konfime a fini, kidonk plas la retounen nan tiraj la.' },
  }[lang]
}

export function notSelectedCopy(lang: EmailLang, eventTitle: string): Copy {
  return {
    en: { title: `Not picked this time: ${eventTitle}`, body: 'Thanks for entering. Keep an eye out for the next one.' },
    fr: { title: `Pas tiré au sort cette fois : ${eventTitle}`, body: 'Merci de votre participation. Restez attentif au prochain.' },
    ht: { title: `Yo pa t chwazi w fwa sa a: ${eventTitle}`, body: 'Mèsi paske w te patisipe. Rete veye pwochen an.' },
  }[lang]
}

export function bonusCopy(lang: EmailLang, eventTitle: string, entries: number): Copy {
  return {
    en: { title: `Bonus entry: ${eventTitle}`, body: `A friend entered with your link. You now have ${entries} entries.` },
    fr: { title: `Participation bonus : ${eventTitle}`, body: `Un ami a participé avec votre lien. Vous avez maintenant ${entries} participations.` },
    ht: { title: `Antre bonis: ${eventTitle}`, body: `Yon zanmi antre ak lyen ou. Kounye a ou gen ${entries} antre.` },
  }[lang]
}

export async function notifyBonusEntry(p: { userId: string; eventId: string; event: any; entries: number }) {
  const lang = await userLang(p.userId)
  await deliver(p.userId, 'draw_bonus_entry', bonusCopy(lang, eventTitleOf(p.event), p.entries), `/events/${p.eventId}`, {
    eventId: p.eventId,
    entries: p.entries,
  })
}

export async function notifyDrawConfirmed(p: { userId: string; eventId: string; event: any; quantity: number; requestId: string }) {
  const lang = await userLang(p.userId)
  await deliver(
    p.userId,
    'attend_request_approved',
    confirmedCopy(lang, eventTitleOf(p.event), p.quantity),
    `/tickets/event/${p.eventId}`,
    { eventId: p.eventId, requestId: p.requestId, ticketCount: p.quantity }
  )
}

export async function notifyDrawExpired(p: { userId: string; eventId: string; event: any; requestId: string }) {
  const lang = await userLang(p.userId)
  await deliver(p.userId, 'draw_expired', expiredCopy(lang, eventTitleOf(p.event)), `/events/${p.eventId}`, {
    eventId: p.eventId,
    requestId: p.requestId,
  })
}

export async function notifyDrawNotSelected(p: { userId: string; eventId: string; event: any; requestId: string }) {
  const lang = await userLang(p.userId)
  await deliver(p.userId, 'draw_not_selected', notSelectedCopy(lang, eventTitleOf(p.event)), `/events/${p.eventId}`, {
    eventId: p.eventId,
    requestId: p.requestId,
  })
}

/** A winner: push + in-app + email, all pointing at the event page's Confirm button. */
export async function notifyDrawSelected(p: {
  userId: string
  email: string | null
  eventId: string
  event: any
  confirmBy: string
  requestId: string
}) {
  const { resolveEmailLang } = await import('@/lib/email-kit/recipient')
  const lang = await resolveEmailLang({ userId: p.userId, email: p.email, event: p.event })
  const title = eventTitleOf(p.event)
  const by = confirmByLabel(p.confirmBy, p.event, lang)
  await deliver(p.userId, 'draw_selected', selectedCopy(lang, title, by), `/events/${p.eventId}`, {
    eventId: p.eventId,
    requestId: p.requestId,
    confirmBy: p.confirmBy,
  })
  if (!p.email) return
  try {
    const { sendEmail } = await import('@/lib/email')
    const mail = drawSelectedEmail(lang, p.eventId, p.event, by)
    await sendEmail({ to: p.email, subject: mail.subject, html: mail.html })
  } catch (error) {
    console.error('[draws] winner email failed', (error as any)?.message)
  }
}

const EMAIL_COPY = {
  en: {
    subject: (e: string) => `You were picked for ${e}`,
    preheader: (by: string) => `Confirm your spot by ${by}.`,
    status: 'Picked',
    eyebrow: 'you were picked',
    deadline: 'Confirm by',
    cta: 'Confirm my spot',
    next: 'what happens next',
    steps: [
      'Open the event and tap Confirm my spot. Your ticket arrives right away.',
      "Can't make it? Tap Give back my spot so someone else can go.",
      'If you do nothing before the deadline, the spot goes back into the draw.',
    ],
  },
  fr: {
    subject: (e: string) => `Vous avez été tiré au sort pour ${e}`,
    preheader: (by: string) => `Confirmez votre place avant ${by}.`,
    status: 'Tiré au sort',
    eyebrow: 'vous avez été tiré au sort',
    deadline: 'Confirmer avant',
    cta: 'Confirmer ma place',
    next: 'la suite',
    steps: [
      "Ouvrez l'événement et touchez Confirmer ma place. Votre billet arrive tout de suite.",
      'Vous ne pouvez pas venir ? Touchez Rendre ma place pour qu’une autre personne en profite.',
      'Sans réponse avant l’heure limite, la place retourne au tirage.',
    ],
  },
  ht: {
    subject: (e: string) => `Yo chwazi w pou ${e}`,
    preheader: (by: string) => `Konfime plas ou anvan ${by}.`,
    status: 'Chwazi',
    eyebrow: 'yo chwazi w',
    deadline: 'Konfime anvan',
    cta: 'Konfime plas mwen',
    next: 'sa k ap vini apre',
    steps: [
      'Louvri evènman an epi peze Konfime plas mwen. Tikè ou rive touswit.',
      'Ou pa ka vini? Peze Remèt plas mwen pou yon lòt moun ka ale.',
      'Si w pa fè anyen anvan lè a, plas la retounen nan tiraj la.',
    ],
  },
} satisfies Record<EmailLang, unknown>

export function drawSelectedEmail(lang: EmailLang, eventId: string, event: any, by: string) {
  const t = EMAIL_COPY[lang]
  const eventTitle = eventTitleOf(event) || 'Tikèm'
  const posterUrl = String(event?.banner_image_url || '').trim() || null
  const venue = [event?.venue_name, event?.city].filter(Boolean).join(', ')
  const url = `${kit.appUrl()}/events/${encodeURIComponent(eventId)}`
  const html = kit.renderEmail({
    lang,
    title: eventTitle,
    preheader: t.preheader(by),
    status: { label: t.status, tone: 'teal' },
    footer: 'attendee',
    blocks: [
      kit.poster(posterUrl, eventTitle),
      posterUrl ? kit.gap(28) : '',
      kit.serifEyebrow(t.eyebrow),
      kit.title(eventTitle),
      venue ? kit.meta(venue) : '',
      kit.gap(28),
      kit.metric(t.deadline, by),
      kit.button(t.cta, url),
      kit.gap(40),
      kit.serifHeading(t.next),
      kit.steps(t.steps),
    ],
  })
  return { subject: t.subject(eventTitle), html }
}
