import { NextRequest, NextResponse, after } from 'next/server'
import { requireAuth } from '@/lib/auth'
import { adminAuth, adminDb } from '@/lib/firebase/admin'
import { sendEmail } from '@/lib/email'
import { renderEmail, poster, title, meta, eyebrow, p, gap, button, textLink, C } from '@/lib/email-kit/layout'
import { formatEventWhen, type EmailLang } from '@/lib/email-kit/i18n'
import { resolveEmailLang } from '@/lib/email-kit/recipient'
import { eventInstantIso } from '@/lib/email-templates/reminder'
import { clientIp, consumeRateLimit } from '@/lib/rate-limit'
import { createNotification } from '@/lib/notifications/helpers'
import { sendPushNotification } from '@/lib/notification-triggers'
import {
  assertEventOwner,
  expiresIn48h,
  InviteMethod,
  inviteDeepLinkFor,
  inviteUrlFor,
  normalizePermissions,
  randomToken,
  sha256Hex,
  serverTimestamp,
  normalizeInvitePhoneE164,
} from '@/app/api/staff/_utils'

async function resolveExistingUserId(params: {
  method: InviteMethod
  targetEmail?: string
  targetPhone?: string
}): Promise<string | null> {
  const { method, targetEmail, targetPhone } = params

  if (method === 'email' && targetEmail) {
    // Prefer Auth lookup.
    try {
      const record = await adminAuth.getUserByEmail(targetEmail)
      if (record?.uid) return record.uid
    } catch {
      // fall through
    }

    // Fallback to users collection.
    try {
      const snap = await adminDb.collection('users').where('email', '==', targetEmail).limit(1).get()
      if (!snap.empty) return snap.docs[0].id
    } catch {
      // ignore
    }
  }

  if (method === 'phone' && targetPhone) {
    const raw = String(targetPhone).trim()
    const digits = raw.replace(/[^0-9]/g, '')

    // Try a few common representations (raw, E.164-ish Haiti).
    const candidates = Array.from(
      new Set(
        [
          raw,
          digits,
          digits.length === 8 ? `+509${digits}` : null,
          digits.length === 11 && digits.startsWith('509') ? `+${digits}` : null,
          raw.startsWith('+') ? raw : null,
        ].filter(Boolean) as string[]
      )
    )

    for (const candidate of candidates) {
      try {
        const record = await adminAuth.getUserByPhoneNumber(candidate)
        if (record?.uid) return record.uid
      } catch {
        // try next
      }
    }

    // Fallback to users collection.
    try {
      const phoneCandidates = Array.from(new Set([raw, digits, ...candidates]))
      for (const phone of phoneCandidates) {
        const snap = await adminDb.collection('users').where('phone_number', '==', phone).limit(1).get()
        if (!snap.empty) return snap.docs[0].id
      }
    } catch {
      // ignore
    }
  }

  return null
}

/**
 * Phone invites are ON again (owner, 2026-12-02): phone sign-in is live, and the
 * invite reaches the person by the organizer's own WhatsApp (the app and the web
 * open a message with the link to the number). The server sends no SMS: it has
 * no provider. Redemption needs the phone the person signs in with to equal the
 * number, compared in E.164.
 */
const PHONE_STAFF_INVITES_ENABLED = true

export async function POST(request: NextRequest) {
  try {
    const { user, error } = await requireAuth()
    if (error || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    // No account-role gate: an admin/manager of the event's org may be any
    // account. assertEventOwner below decides (lib/organizer/teamRoles.ts).

    const body = await request.json().catch(() => ({}))
    const eventId = String(body?.eventId || '')
    const method = String(body?.method || '') as InviteMethod
    const targetEmail = body?.targetEmail ? String(body.targetEmail).toLowerCase() : undefined
    const targetPhone = body?.targetPhone ? String(body.targetPhone) : undefined

    if (!eventId) return NextResponse.json({ error: 'eventId is required' }, { status: 400 })
    if (method !== 'email' && method !== 'phone' && method !== 'link') {
      return NextResponse.json({ error: 'Invalid method' }, { status: 400 })
    }
    if (method === 'phone' && !PHONE_STAFF_INVITES_ENABLED) {
      return NextResponse.json({ error: 'Phone invites are not available yet. Use a link or an email.' }, { status: 400 })
    }
    if (method === 'email' && !targetEmail) {
      return NextResponse.json({ error: 'targetEmail is required for email invites' }, { status: 400 })
    }
    if (method === 'phone' && !targetPhone) {
      return NextResponse.json({ error: 'targetPhone is required for phone invites' }, { status: 400 })
    }
    const targetPhoneE164 = method === 'phone' ? normalizeInvitePhoneE164(targetPhone || '') : null
    if (method === 'phone' && !targetPhoneE164) {
      return NextResponse.json({ error: 'Enter the phone number with its country code, like +509 3712 3456.' }, { status: 400 })
    }

    if (user.role !== 'admin') {
      await assertEventOwner({ eventId, uid: user.id })
    }

    // Each email/phone invite sends a message to an address the caller typed.
    // Without limits this route is an open relay for Tikèm-branded email/SMS
    // (and SMS costs money). Limit per caller, per IP, and per recipient.
    const HOUR = 60 * 60 * 1000
    const contactKey =
      method === 'email' ? targetEmail : method === 'phone' ? targetPhoneE164 : null
    const checks = await Promise.all([
      consumeRateLimit({ key: `staff-invite:uid:${user.id}`, limit: 30, windowMs: HOUR }),
      consumeRateLimit({ key: `staff-invite:ip:${clientIp(request)}`, limit: 60, windowMs: HOUR }),
      contactKey
        ? consumeRateLimit({ key: `staff-invite:contact:${contactKey}`, limit: 5, windowMs: 24 * HOUR })
        : Promise.resolve({ limited: false }),
    ])
    if (checks.some((c) => c.limited)) {
      return NextResponse.json({ error: 'Too many invites. Please try again later.' }, { status: 429 })
    }

    const token = randomToken(32)
    const tokenHash = sha256Hex(token)

    const expiresAt = expiresIn48h()
    const inviteRef = adminDb.collection('events').doc(eventId).collection('invites').doc()

    await inviteRef.set({
      tokenHash,
      method,
      targetEmail: method === 'email' ? targetEmail : null,
      targetPhone: method === 'phone' ? targetPhoneE164 : null,
      role: 'staff',
      permissions: normalizePermissions(body?.permissions),
      expiresAt,
      revokedAt: null,
      usedAt: null,
      usedBy: null,
      createdAt: serverTimestamp(),
      createdBy: user.id,
    })

    const inviteUrl = inviteUrlFor(eventId, token)
    const inviteDeepLink = inviteDeepLinkFor(eventId, token)

    // Delivery (email/SMS/notification/push) runs after the response is sent:
    // the caller's latency no longer reveals whether the contact is an existing
    // account, and a slow provider cannot time the request out.
    after(async () => {
      // Always send delivery message for email/phone invites.
      if (method === 'email' && targetEmail) {
        try {
          const eventSnap = await adminDb.collection('events').doc(eventId).get()
          const eventData = eventSnap.exists ? ((eventSnap.data() as any) ?? {}) : null
          const lang = await resolveEmailLang({ email: targetEmail, event: eventData })
          const { subject, html } = staffInviteEmail(lang, eventData, inviteUrl, inviteDeepLink)

          await sendEmail({ to: targetEmail, subject, html })
        } catch (emailError) {
          console.error('Failed to send staff invite email:', emailError)
        }
      }

      // If the invited email/phone already belongs to an existing user, also surface the invite
      // in their in-app Notifications so they can accept from there.
      if (method === 'email' || method === 'phone') {
        try {
          const existingUserId = await resolveExistingUserId({ method, targetEmail, targetPhone: targetPhoneE164 || undefined })

          if (existingUserId) {
            const eventSnap = await adminDb.collection('events').doc(eventId).get()
            const eventTitle = eventSnap.exists
              ? String((eventSnap.data() as any)?.title || (eventSnap.data() as any)?.name || 'an event')
              : 'an event'

            const actionUrl = `/invite?eventId=${encodeURIComponent(eventId)}&token=${encodeURIComponent(token)}`

            await createNotification(
              existingUserId,
              'staff_invite',
              'Staff invitation',
              `You have been invited to join "${eventTitle}" as staff.`,
              actionUrl,
              {
                eventId,
                inviteId: inviteRef.id,
                token,
                method,
                role: 'staff',
                permissions: normalizePermissions(body?.permissions),
                eventTitle,
              }
            )

            // Best-effort push (mobile + web)
            await sendPushNotification(
              existingUserId,
              'Staff invitation',
              `You have been invited to join "${eventTitle}" as staff.`,
              inviteUrl,
              { type: 'staff_invite', eventId, inviteId: inviteRef.id, deepLink: inviteDeepLink }
            )
          }
        } catch (notificationError) {
          console.error('Failed to create staff invite notification:', notificationError)
        }
      }
    })

    return NextResponse.json({
      inviteId: inviteRef.id,
      inviteUrl,
      targetPhone: targetPhoneE164,
      expiresAt: expiresAt.toDate().toISOString(),
    })
  } catch (err: any) {
    const message = err?.message || 'Failed to create invite'
    const status = message === 'Event not found' ? 404 : message.includes('Only the event owner') ? 403 : 500
    return NextResponse.json({ error: message }, { status })
  }
}

const STAFF_INVITE_COPY = {
  en: {
    fallbackTitle: 'an event',
    subject: (e: string) => `You're invited to be staff: ${e}`,
    preheader: (e: string) => `You have been invited to join ${e} as staff.`,
    status: 'Invite',
    eyebrow: 'Staff invitation',
    headline: (e: string) => `Join the team for ${e}`,
    body: 'You have been invited to join this event as staff on Tikèm. Accept the invite to get access in the Tikèm app.',
    accept: 'Accept your invite',
    openApp: 'Open in the Tikèm app',
    expires: 'This invite expires in 48 hours.',
  },
  fr: {
    fallbackTitle: 'un événement',
    subject: (e: string) => `Invitation à rejoindre l'équipe : ${e}`,
    preheader: (e: string) => `Vous êtes invité à rejoindre l'équipe de ${e}.`,
    status: 'Invitation',
    eyebrow: "Invitation à l'équipe",
    headline: (e: string) => `Rejoignez l'équipe de ${e}`,
    body: "Vous êtes invité à rejoindre l'équipe de cet événement sur Tikèm. Acceptez l'invitation pour y accéder dans l'application Tikèm.",
    accept: "Accepter l'invitation",
    openApp: "Ouvrir dans l'application Tikèm",
    expires: 'Cette invitation expire dans 48 heures.',
  },
  ht: {
    fallbackTitle: 'yon evènman',
    subject: (e: string) => `Yo envite w nan ekip la: ${e}`,
    preheader: (e: string) => `Yo envite w vin nan ekip ${e}.`,
    status: 'Envitasyon',
    eyebrow: 'Envitasyon ekip',
    headline: (e: string) => `Vin nan ekip ${e}`,
    body: 'Yo envite w vin nan ekip evènman sa a sou Tikèm. Aksepte envitasyon an pou w ka antre nan app Tikèm nan.',
    accept: 'Aksepte envitasyon an',
    openApp: 'Louvri l nan app Tikèm nan',
    expires: 'Envitasyon sa a ap ekspire nan 48 èdtan.',
  },
} satisfies Record<EmailLang, unknown>

function staffInviteEmail(
  lang: EmailLang,
  event: Record<string, any> | null,
  inviteUrl: string,
  inviteDeepLink: string
): { subject: string; html: string } {
  const t = STAFF_INVITE_COPY[lang]
  const eventTitle =
    String(event?.title || event?.name || '').replace(/[\r\n]+/g, ' ').trim() || t.fallbackTitle
  const posterUrl = String(event?.banner_image_url || '').trim() || null
  const when = event ? formatEventWhen(eventInstantIso(event.start_datetime), lang, event) : null
  const metaLine = [when?.line, [event?.venue_name, event?.city].filter(Boolean).join(', ')].filter(Boolean).join(' · ')
  const html = renderEmail({
    lang,
    title: t.headline(eventTitle),
    preheader: t.preheader(eventTitle),
    status: { label: t.status, tone: 'teal' },
    footer: 'account',
    blocks: [
      poster(posterUrl, eventTitle),
      posterUrl ? gap(28) : '',
      eyebrow(t.eyebrow),
      title(t.headline(eventTitle), 34),
      metaLine ? meta(metaLine) : '',
      gap(20),
      p(t.body),
      gap(4),
      button(t.accept, inviteUrl),
      textLink(t.openApp, inviteDeepLink),
      gap(20),
      p(t.expires, C.text3),
    ],
  })
  return { subject: t.subject(eventTitle), html }
}
