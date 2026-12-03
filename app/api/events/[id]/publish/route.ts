import { isPubliclyListed } from '@/lib/events/visibility'
import { NextRequest, NextResponse } from 'next/server'
import { cleanEventLanguages } from '@/lib/event-languages'
import { adminDb } from '@/lib/firebase/admin'
import { requireAuth } from '@/lib/auth'
import { sendDiscretionary } from '@/lib/notifications/campaigns'
import { followerNewEventCopy } from '@/lib/notifications/follower-new-event'
import { isSociallyVisibleEvent } from '@/lib/social/event-privacy'
import { resolveEventCountry } from '@/lib/event-country'
import { normalizeCountryCode } from '@/lib/payment-provider'
import { checkPaidPublishGate } from '@/lib/events/publish-gate'
import { isAdmin as isAdminEmail } from '@/lib/admin'
import { canOnEvent } from '@/lib/organizer/context'
import { isEventCancelled, publishBlockReason, PUBLISH_BLOCK_MESSAGES } from '@/lib/events/publishGuard'
import { sendEmail, getEventCreatedEmail, emailSubjects } from '@/lib/email'
import { formatEventWhen } from '@/lib/email-kit/i18n'
import { resolveEmailLang } from '@/lib/email-kit/recipient'
import { appUrl } from '@/lib/email-kit/layout'
import { MIN_PAID_PRICE_ERROR_CODE, publishPriceBelowMinimum } from '@/lib/min-paid-price'
import { readOrgBrandAdmin } from '@/lib/firestore/org-brand-server'
import { isPaidEvent, sellsTicketsElsewhere } from '@/lib/events/paid-event'
import { cleanPosterAlt } from '@/lib/posterAlt'
import { firstPublishStamp } from '@/lib/events/publishedAt'
import { inferEventCategory } from '@/lib/events/categoryInfer'
import { privateFlag } from '@/lib/events/private-access'

const TIER_LIMIT = 25

async function loadTiers(eventId: string): Promise<any[]> {
  const tiersSnapshot = await adminDb
    .collection('ticket_tiers')
    .where('event_id', '==', eventId)
    .limit(TIER_LIMIT)
    .get()
  return tiersSnapshot.docs.map((d: any) => d.data() || {})
}

function toIso(value: any): string | null {
  if (!value) return null
  const d = typeof value?.toDate === 'function' ? value.toDate() : new Date(value)
  return Number.isNaN(d.getTime()) ? null : d.toISOString()
}

/**
 * "Your event is live" — sent to the organizer ONCE per event, on its first publish.
 *
 * `live_email_sent_at` is claimed in a transaction BEFORE sending, so a double tap or
 * an unpublish/republish never sends a second copy. If the send fails the claim is
 * released, so the next publish can try again. Best-effort throughout: the event is
 * already published and nothing here may fail that.
 */
async function sendEventLiveEmailOnce(params: {
  eventId: string
  eventData: any
  organizerData: any
  organizerName: string
  tiers: any[] | null
}) {
  const { eventId, eventData, organizerData } = params
  const to = String(organizerData?.email || '').trim()
  if (!to || eventData?.live_email_sent_at) return

  // An event that already happened is being re-listed, not launched.
  const startIso = toIso(eventData?.start_datetime)
  if (startIso && new Date(startIso).getTime() < Date.now()) return

  const eventRef = adminDb.collection('events').doc(eventId)
  const claimedAt = new Date().toISOString()
  const claimed = await adminDb.runTransaction(async (tx: any) => {
    const snap = await tx.get(eventRef)
    if (!snap.exists || (snap.data() as any)?.live_email_sent_at) return false
    tx.update(eventRef, { live_email_sent_at: claimedAt })
    return true
  })
  if (!claimed) return

  try {
    const lang = await resolveEmailLang({ explicit: organizerData?.language, event: eventData })
    const when = formatEventWhen(startIso, lang, eventData)
    const tiers = params.tiers ?? (await loadTiers(eventId))

    // Capacity: the sum of tier quantities (only when we saw every tier), else the
    // event-level cap. Price from: the lowest tier price, else the event price.
    let capacity: number | undefined
    if (tiers.length > 0 && tiers.length < TIER_LIMIT) {
      const total = tiers.reduce((sum, t) => sum + (Number(t?.total_quantity ?? t?.quantity ?? 0) || 0), 0)
      if (total > 0) capacity = total
    } else if (tiers.length === 0) {
      const cap = Number(eventData?.max_tickets ?? eventData?.capacity ?? eventData?.total_tickets ?? 0)
      if (cap > 0) capacity = cap
    }
    const prices = tiers.map((t) => Number(t?.price)).filter((n) => Number.isFinite(n) && n >= 0)
    const eventPrice = Number(eventData?.ticket_price)
    const priceFrom = prices.length > 0 ? Math.min(...prices) : Number.isFinite(eventPrice) ? eventPrice : undefined

    const eventTitle = String(eventData?.title || '').trim() || 'Tikèm'
    const sent = await sendEmail({
      to,
      subject: emailSubjects.eventCreated(lang, eventTitle),
      html: getEventCreatedEmail({
        lang,
        organizerName: params.organizerName,
        eventTitle,
        eventDate: when ? when.line : '',
        eventId,
        posterUrl: String(eventData?.banner_image_url || '').trim() || null,
        venue: [eventData?.venue_name, eventData?.city].filter(Boolean).join(', ') || undefined,
        capacity,
        priceFrom,
        currency: String(eventData?.currency || '').trim() || undefined,
        eventUrl: `${appUrl()}/events/${encodeURIComponent(eventId)}`,
      }),
    })
    if (!sent?.success) throw new Error(sent?.error || 'send failed')
  } catch (err) {
    console.error('[publish] event-live email failed', (err as any)?.message)
    // Release the claim so a later publish can retry.
    await eventRef.update({ live_email_sent_at: null }).catch(() => {})
  }
}

export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { user, error } = await requireAuth()
    
    if (error || !user) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
    }

    const { id } = await params
    const body = await request.json()
    const { is_published } = body

    // Only a real boolean. A truthy non-boolean used to skip the paid-publish gate
    // below (which ran on `=== true`) while still writing status 'published'.
    if (typeof is_published !== 'boolean') {
      return NextResponse.json({ error: 'is_published must be a boolean' }, { status: 400 })
    }

    // Non-blocking advisories returned alongside a SUCCESSFUL publish. Nothing
    // here may ever stop a publish — the hard gates are the 403s below.
    const warnings: Array<Record<string, any>> = []
    let clearPayoutBlock = false

    // Verify event ownership
    const eventDoc = await adminDb.collection('events').doc(id).get()
    
    if (!eventDoc.exists) {
      return NextResponse.json({ error: 'Event not found' }, { status: 404 })
    }

    const eventData = eventDoc.data()!

    const admin =
      (user as any).role === 'admin' ||
      (user as any).role === 'super_admin' ||
      isAdminEmail((user as any).email_verified ? user.email : null)

    // The event's org team (owner, admin, manager) or a platform admin.
    if (!admin && !(await canOnEvent(user, eventData, 'manage_events')).allowed) {
      return NextResponse.json({ error: 'Unauthorized' }, { status: 403 })
    }

    // Everything below acts for the EVENT's organizer (an admin may be the caller).
    const organizerId = String(eventData.organizer_id || user.id)
    const organizerDoc = await adminDb.collection('users').doc(organizerId).get()
    const organizerData = organizerDoc.exists ? organizerDoc.data() : null

    // Cancelled, rejected, auto-hidden or frozen events, and banned organizers:
    // only an admin may put them (back) on sale. Unpublishing is always allowed.
    if (is_published && !admin) {
      const blocked = publishBlockReason(eventData, organizerData)
      if (blocked) {
        return NextResponse.json({ error: PUBLISH_BLOCK_MESSAGES[blocked], code: blocked }, { status: 403 })
      }
    }

    // Launch policy — "verify at the money, not at the door":
    // Haiti (HT) organizers may publish PAID events WITHOUT identity verification
    // and without an active payout profile. Identity/KYC is instead enforced at
    // disbursement time by the withdrawal/payout routes, so funds can only ever be
    // paid out to a verified organizer with a valid payout profile. This lets HT
    // organizers list and sell first, then complete KYC before cashing out.
    //
    // Stripe Connect markets (US/CA/FR) keep the full pre-publish gate: destination charges require
    // completed Connect onboarding (identity + charges/payouts enabled) before any
    // money can be collected, so those checks must pass before publishing.
    let tiers: any[] | null = null
    if (is_published) {
      tiers = await loadTiers(id)

      // Minimum paid price (US/CA 2.00, FR 1.00 EUR): an absorbed fixed fee
      // must never exceed the ticket price. The composers check this first;
      // this is the authoritative refusal. Free and Haiti tiers pass.
      // Sold elsewhere (a synced Eventbrite copy): the price is only a label.
      const belowMin = sellsTicketsElsewhere(eventData, tiers)
        ? null
        : publishPriceBelowMinimum(
            eventData,
            tiers,
            (await resolveEventCountry(eventData)) || eventData?.country
          )
      if (belowMin) {
        const currency = String(eventData?.currency || '').toUpperCase()
        return NextResponse.json(
          {
            error: `A paid ticket must cost at least ${belowMin.minimum.toFixed(2)}${currency ? ` ${currency}` : ''}${
              belowMin.tierName ? ` ("${belowMin.tierName}" is ${belowMin.price.toFixed(2)})` : ''
            }. Raise the price or make the ticket free.`,
            code: MIN_PAID_PRICE_ERROR_CODE,
            minimum: belowMin.minimum,
          },
          { status: 400 }
        )
      }

      const paid = isPaidEvent(eventData, tiers)
      if (paid) {
        const resolvedCountry = await resolveEventCountry(eventData)
        const gate = await checkPaidPublishGate({
          organizerId,
          country: resolvedCountry || eventData?.country,
        })

        if (!gate.ok) {
          return NextResponse.json({ error: gate.error, code: gate.code }, { status: gate.status })
        }

        warnings.push(...gate.warnings)

        // This event has just re-passed the gate, so any block the health sweep
        // recorded is stale. Clear it here: an auto-unpublished event leaves the
        // sweep's `is_published == true` query and could never clear its own marker.
        if (eventData.payout_blocked) {
          clearPayoutBlock = true
        }
      }
    }

    // Update publish status
    const resolvedCountry = await resolveEventCountry(eventData)
    const existingCountry = normalizeCountryCode(eventData?.country)
    // Unpublishing a cancelled event must not overwrite 'cancelled' with 'draft'.
    const nextStatus = is_published ? 'published' : isEventCancelled(eventData) ? 'cancelled' : 'draft'
    const updatePayload: Record<string, any> = {
      is_published,
      status: nextStatus,
      updated_at: new Date(),
      // The first time it goes public (lib/events/publishedAt): Home's "Recently added".
      ...(is_published ? firstPublishStamp(eventData) : {}),
      // An event goes public with a category: an old one (or an import) with
      // none gets one guessed from its text (lib/events/categoryInfer), so it
      // shows in the home category rails. An organizer's pick is never touched.
      ...(is_published && !String(eventData.category || '').trim()
        ? { category: inferEventCategory({ title: eventData.title, description: eventData.description }).category, category_auto: true }
        : {}),
      // The flag public listings filter on (lib/events/private-access): an
      // event created without it would never show in a feed.
      ...(typeof eventData?.is_private === 'boolean' ? {} : privateFlag(eventData)),
      ...(clearPayoutBlock
        ? {
            payout_blocked: false,
            payout_blocked_code: null,
            payout_blocked_reason: null,
            payout_blocked_at: null,
          }
        : {}),
    }

    // The flyer description (lib/posterAlt.ts) is written by the composers
    // straight to Firestore; the rules cap it, and publishing is the server's
    // chance to normalize whatever a client sent (non-string, whitespace, over
    // POSTER_ALT_MAX) before it is read aloud on every card.
    if (eventData.poster_alt !== undefined && eventData.poster_alt !== null) {
      const cleaned = cleanPosterAlt(eventData.poster_alt)
      if (cleaned !== eventData.poster_alt) updatePayload.poster_alt = cleaned || null
    }

    // The event's language(s) (lib/event-languages): the rules check the
    // shape; publishing is the server's chance to keep only known codes, once.
    if (eventData && 'languages' in eventData) {
      const languages = cleanEventLanguages((eventData as any).languages)
      if (JSON.stringify(languages) !== JSON.stringify((eventData as any).languages)) updatePayload.languages = languages
    }

    // Persist a normalized country code when we can determine it.
    if (resolvedCountry && resolvedCountry !== existingCountry) {
      updatePayload.country = resolvedCountry
    }

    // Stamp the denormalized organizer display name so event cards render the
    // organizer correctly WITHOUT an extra profile read. The organization brand
    // name wins over the personal full name (falls back to it when unset).
    // The brand is read from its canonical home (lib/profile/org-brand.ts).
    const organizerBrand = await readOrgBrandAdmin(organizerId)
    const organizerName = String(
      organizerBrand.organization_name || organizerData?.full_name || ''
    ).trim()
    if (organizerName) updatePayload.organizer_name = organizerName

    await adminDb.collection('events').doc(id).update(updatePayload)

    // Holders are told when a live event moves (lib/events/change-notices):
    // publishing stores the baseline the next edit is compared with. Best
    // effort: a failure here must never fail the publish.
    if (is_published) {
      try {
        const { observeEventChange } = await import('@/lib/events/change-notices')
        await observeEventChange(id, { ...eventData, ...updatePayload })
      } catch (e) {
        console.warn('[publish] change baseline not stored', id, (e as any)?.message)
      }
    }

    // If publishing for the first time, notify followers. Not for an unlisted
    // event (lib/events/visibility): it is shared by link only.
    if (is_published && !eventData.is_published && isPubliclyListed(eventData)) {
      try {
        // Get organizer followers from Firestore
        const followersSnapshot = await adminDb
          .collection('organizer_follows')
          .where('organizer_id', '==', organizerId)
          .get()

        const allFollowerIds: string[] = followersSnapshot.docs.map((doc: any) => doc.data().follower_id).filter(Boolean)
        // Defense in depth: blocking removes the follow, but never notify a
        // follower who has this organizer blocked (lib/moderation/blocks.ts).
        const blockSnaps = allFollowerIds.length
          ? await adminDb.getAll(
              ...allFollowerIds.map((fid) =>
                adminDb.collection('users').doc(fid).collection('blocked_organizers').doc(organizerId)
              )
            )
          : []
        const followerIds = allFollowerIds.filter((_fid, i) => !blockSnaps[i]?.exists)

        // A password-protected or unlisted event is shared by link on purpose:
        // never announce it to followers (lib/social/event-privacy).
        if (followerIds.length > 0 && isSociallyVisibleEvent({ ...eventData, ...updatePayload })) {
          // Each follower through the discretionary gate (sendDiscretionary:
          // their "Organizers you follow" switch, quiet hours, once per event),
          // in their own language. This push used to bypass all three.
          const who = organizerName || eventData.organizer_name || ''
          const notifications = followerIds.map((followerId: string) =>
            sendDiscretionary({
              userId: followerId,
              category: 'organizer_follow',
              capKey: `new_event:${id}`,
              type: 'event_updated',
              title: '',
              body: '',
              copy: (u) => followerNewEventCopy(u?.language, who, eventData.title || ''),
              url: `/events/${id}`,
              data: { eventId: id, organizerId, kind: 'new_event' },
            })
          )

          const sent = (await Promise.all(notifications)).filter(Boolean).length
          console.log(`Notified ${sent}/${followerIds.length} followers about new event ${id}`)
        }
      } catch (notifyError) {
        console.error('Error notifying followers:', notifyError)
        // Don't fail the publish operation if notifications fail
      }
    }

    // First publish: tell the organizer their event is live (once per event, best-effort).
    if (is_published && !eventData.is_published) {
      try {
        await sendEventLiveEmailOnce({ eventId: id, eventData, organizerData, organizerName, tiers })
      } catch (liveEmailError) {
        console.error('[publish] event-live email skipped', (liveEmailError as any)?.message)
      }
    }

    return NextResponse.json({ success: true, is_published, warnings })
  } catch (error) {
    console.error('Error toggling publish status:', error)
    return NextResponse.json({ error: 'Internal server error' }, { status: 500 })
  }
}
