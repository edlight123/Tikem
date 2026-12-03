import { readHolderNames } from '@/lib/tickets/holder-names'
import { NextResponse } from 'next/server'
import { adminDb } from '@/lib/firebase/admin'
import { clientIpKey, consumeRateLimit } from '@/lib/rate-limit'
import { getCurrentUser } from '@/lib/auth'
import { hasEventAccess } from '@/lib/events/access-guard'
import { promoCanCoverOrder, promoBuyerKey, resolvePromoCode, type PromoDoc } from '@/lib/promo-codes'
import { resolvePromoterCode } from '@/lib/promoters'
import { resolveOrderAttribution } from '@/lib/tracking-links'
import {
  beginGuestCheckout,
  identityFromUser,
  type CheckoutIdentity,
} from '@/lib/guest/checkout'
import { guestTicketUrl, normalizePhone } from '@/lib/guest/identity'
import {
  checkEventPurchasable,
  invalidQuantityRefusal,
  normalizeTierLines,
  parseTicketQuantity,
} from '@/lib/tickets/purchasable'
// The free-ticket limits are shared with the card route, which can carry free
// lines in a multi-tier cart (lib/tickets/free-claim-policy).
import { FREE_ORDER_CEILING, MAX_FREE_TICKETS_PER_CLAIM, freeOrderCeilingFor } from '@/lib/tickets/free-claim-policy'
import { FAMILY_MAX_LIMIT, freeClaimCapFor } from '@/lib/events/family'
import { MAX_DOOR_TICKETS_PER_PERSON } from '@/lib/tickets/pay-at-door'
import { issueFreeClaim } from '@/lib/tickets/free-claim-issue'
import {
  eventAllowedPlusOnes,
  eventRequiresApproval,
  parseAttendInput,
  type PlusOne,
} from '@/lib/events/approval'
import { eventQuestions, validateRegistrationAnswers } from '@/lib/registration-questions/questions'
import { saveAnswersForTickets } from '@/lib/registration-questions/server'

/**
 * Error responses carry BOTH a human-readable English `error` (unchanged wording,
 * so shipped clients and logs keep working) and a stable machine `code`. Clients
 * localize off `code` — mobile build 10 ignores it, newer clients use it instead
 * of showing raw English server copy to a buyer.
 */
function fail(error: string, code: string, status = 400) {
  return NextResponse.json({ error, code }, { status })
}


/** No claim is ever larger than this: the door cap (6), the largest family (8) or the free order ceiling (10). */
const OUTER_CAP = Math.max(MAX_DOOR_TICKETS_PER_PERSON, FAMILY_MAX_LIMIT, FREE_ORDER_CEILING)

export async function POST(request: Request) {
  try {
    // A missing session is no longer fatal: an RSVP may be claimed by a GUEST who
    // supplies `guest: { name, email, phone }`. The identity is resolved after the
    // event is loaded (the phone rule and the password gate both depend on it).
    const user = await getCurrentUser()

    console.log('=== CLAIM FREE TICKET ===')
    console.log('User:', user?.id, user?.email)

    // TWO accepted payload shapes:
    //
    //  1. `{ eventId, tierId?, quantity? }` — the ORIGINAL shape. Mobile build 10
    //     is in testers' hands sending exactly this, so its behavior is frozen:
    //     one tier (explicit via `tierId`, or auto-resolved to the event's free
    //     tier), `quantity` clamped to 1..10.
    //  2. `{ eventId, selections: [{ tierId, quantity }] }` — the web selector has
    //     no single-tier enforcement, so a free cart can span several tiers and
    //     quantities. Each line is validated independently and the whole claim is
    //     reserved atomically (all-or-nothing).
    //
    // `selections` wins when present and non-empty; otherwise shape 1 runs verbatim.
    //
    // OPTIONAL `promoCode` (raw code OR promo doc id, exactly like the paid
    // initiators accept) turns this into "issue a claim that the SERVER prices at
    // 0 after applying the promo". Nothing about the client's belief is trusted:
    // the tier price comes from Firestore, the promo comes from `promo_codes`, and
    // the discount is recomputed here. When `promoCode` is absent every code path
    // below behaves exactly as it did before.
    //
    // OPTIONAL `accessCode` is how a GUEST claims on a password-protected event:
    // they have no uid to hold a grant, so they present the code with the claim and
    // it is verified server-side before anything is created. A signed-in claimant
    // still unlocks through /api/events/verify-access and is admitted by their grant.
    const { eventId, quantity = 1, tierId, selections, promoCode, refCode, guest, accessCode, attribution: rawAttribution, plusOnes: rawPlusOnes, registrationAnswers: rawRegistrationAnswers, holderNames: rawHolderNames } =
      await request.json()
    // Whole-number quantities only. A line with quantity 0 is dropped (selectors send
    // untouched tiers at 0); any other non-integer refuses the claim rather than being
    // truncated into an order the claimant did not ask for. The 10-ticket cap below
    // keeps its own message.
    const selectionLines = normalizeTierLines(selections, Number.MAX_SAFE_INTEGER)
    if (!selectionLines.ok) {
      return fail(selectionLines.error, selectionLines.code, selectionLines.status)
    }
    const requestedSelections = selectionLines.lines
    const useSelections = requestedSelections.length > 0
    const requestedPromo = String(promoCode ?? '').trim()
    console.log(
      'Event ID:', eventId,
      'Quantity:', quantity,
      'Tier:', tierId || '(auto)',
      'Selections:', useSelections ? JSON.stringify(requestedSelections) : '(none)',
      'Promo:', requestedPromo ? '(provided)' : '(none)'
    )

    if (!eventId) {
      return fail('Event ID is required', 'missing_event_id', 400)
    }

    if (Array.isArray(selections) && selections.length > 0 && !useSelections) {
      // Caller sent a selections array but every line was unusable.
      return fail('No valid ticket selections provided', 'no_valid_selections', 400)
    }

    // Validate quantity. For the selections shape the total across all tiers is
    // capped — and REFUSED rather than truncated, since silently trimming a
    // multi-tier cart would issue an order the buyer never asked for.
    const selectionsTotal = requestedSelections.reduce((sum, s) => sum + s.quantity, 0)
    // The outer ceiling is the pay-at-the-door cap (6, families); free claims
    // are held to 2 once the event is known (below), and issueFreeClaim checks
    // each claim against its own kind's cap.
    if (useSelections && selectionsTotal > OUTER_CAP) {
      return fail(
        `You can claim at most ${FREE_ORDER_CEILING} free tickets per event.`,
        'too_many_tickets',
        400
      )
    }
    // Shape 1 keeps its frozen clamp to 1..10 for WHOLE numbers; a fractional or
    // non-numeric quantity is refused (it used to reserve 1.5 seats and issue 2).
    let singleQuantity = 1
    if (!useSelections) {
      const asNumber = typeof quantity === 'string' ? Number(quantity) : quantity
      if (typeof asNumber !== 'number' || !Number.isInteger(asNumber)) {
        const refusal = invalidQuantityRefusal(MAX_FREE_TICKETS_PER_CLAIM)
        return fail(refusal.error, refusal.code, refusal.status)
      }
      singleQuantity = Math.min(Math.max(1, asNumber), OUTER_CAP)
    }
    let ticketQuantity = useSelections ? selectionsTotal : singleQuantity
    if (parseTicketQuantity(ticketQuantity, OUTER_CAP) === null) {
      const refusal = invalidQuantityRefusal(MAX_FREE_TICKETS_PER_CLAIM)
      return fail(refusal.error, refusal.code, refusal.status)
    }
    console.log('Validated quantity:', ticketQuantity)

    // Fetch event details from Firestore
    const eventDoc = await adminDb.collection('events').doc(eventId).get()
    
    console.log('Event fetch result:', { exists: eventDoc.exists, id: eventDoc.id })

    if (!eventDoc.exists) {
      return fail('Event not found', 'event_not_found', 404)
    }

    const event = { id: eventDoc.id, ...eventDoc.data() } as any

    // Free claims stay at 2 per person: the legacy shape clamps (frozen
    // contract), a cart over the cap is refused. Pay-at-the-door events allow 6.
    // A family-registration event allows the family size (lib/events/family).
    if (event.pay_at_door !== true) {
      const freeCap = freeOrderCeilingFor(event)
      if (useSelections && selectionsTotal > freeCap) {
        return fail(`You can claim at most ${freeCap} free tickets per event.`, 'too_many_tickets', 400)
      }
      if (!useSelections) ticketQuantity = Math.min(ticketQuantity, freeCap)
    }

    // Cancelled, unpublished, rejected or finished events issue nothing.
    const purchasable = checkEventPurchasable(event)
    if (!purchasable.ok) {
      return fail(purchasable.error, purchasable.code, purchasable.status)
    }

    // Approval-list events issue tickets ONLY when the organizer approves a
    // request (docs/specs/approval-lists-and-plus-ones.md). A direct claim would
    // walk straight past the list.
    if (eventRequiresApproval(event)) {
      return fail('This event requires the host to approve each guest. Send a request instead.', 'approval_required', 403)
    }

    // Resolve the claimant: the signed-in user, or a validated guest contact record.
    // A guest gets a `guest_…` id and a signed retrieval token; everything below treats
    // that id exactly as it treats a uid.
    let identity: CheckoutIdentity
    if (user) {
      identity = identityFromUser(user)
    } else {
      // Unauthenticated claims are capped per network address (an IPv6 /64
      // counts as one) and per event, so a script can neither drain an event's
      // free capacity nor make us mail tickets to arbitrary addresses.
      //  - Per address: 30 an hour, failing closed. Generous on purpose: in
      //    Haiti many phones share one carrier address.
      //  - Per event: counted only AFTER the guest record validates, so junk
      //    requests cannot burn an event's budget and lock real guests out,
      //    and it fails OPEN: the per-person free cap and seat holds already
      //    stop capacity drain, and a counter hiccup must not shut the door.
      const HOUR = 60 * 60 * 1000
      const perIp = await consumeRateLimit({ key: `guest-free-claim:ip:${clientIpKey(request)}`, limit: 30, windowMs: HOUR })
      if (perIp.limited) return fail('Too many requests. Please try again later.', 'rate_limited', 429)
      const guestOutcome = await beginGuestCheckout({
        guestInput: guest,
        event,
        eventId: String(eventId),
        // The normalised client address (first hop; IPv6 as its /64), so the
        // access-code throttle can't be dodged by appending forwarded-for
        // entries or rotating within a /64.
        ipAddress: clientIpKey(request),
        accessCode,
        errorBody: (error, code) => ({ error, code }),
      })
      if (!guestOutcome.ok) return guestOutcome.response
      const perEvent = await consumeRateLimit({
        key: `guest-free-claim:event:${String(eventId)}`,
        limit: 1000,
        windowMs: HOUR,
        failOpen: true,
      })
      if (perEvent.limited) return fail('Too many requests. Please try again later.', 'rate_limited', 429)
      identity = guestOutcome.identity
    }

    // Password-protected events: require a valid access grant before issuing tickets.
    // A guest reaches this line only after beginGuestCheckout verified their code and
    // wrote a grant against their `guest_…` id, so the gate is as strict as it was.
    if (!(await hasEventAccess(event, eventId, identity.id))) {
      return fail('access_code_required', 'access_code_required', 403)
    }

    // ── Promo code, re-validated SERVER-SIDE ────────────────────────────────────
    // Same lookup + same rules as the paid initiators
    // (app/api/moncash-button/initiate/route.ts:157-160,
    //  app/api/create-payment-intent/route.ts:202-208): resolvePromoCode enforces
    // "belongs to THIS event" + is_active + not expired, and promoHasCapacity
    // enforces the usage cap softly here (the cap is enforced ATOMICALLY at
    // redemption below). The difference from the paid path: an unusable promo
    // there just charges full price, whereas here it must REFUSE — silently
    // dropping the discount would hand out a paid ticket for nothing.
    let promo: PromoDoc | null = null
    if (requestedPromo) {
      const resolved = await resolvePromoCode(String(eventId), requestedPromo)
      if (!resolved) {
        return fail('This promo code is not valid for this event.', 'promo_invalid', 400)
      }
      // Same pricing-time mirror of the redemption caps the paid routes use: the
      // whole claim's quantity, and this claimant's per-buyer allowance.
      const cover = await promoCanCoverOrder(resolved, {
        qty: ticketQuantity,
        buyerKey: promoBuyerKey(identity),
      })
      if (!cover.ok) {
        return cover.reason === 'cap'
          ? fail('This promo code has reached its usage limit.', 'promo_exhausted', 400)
          : fail('You have already used this promo code.', 'promo_already_used', 400)
      }
      promo = resolved
    }

    // Promoter attribution (optional). Unlike a promo, an unusable ref changes
    // NOTHING about the claim, so it is silently dropped rather than refused.
    const promoter = refCode ? await resolvePromoterCode(String(eventId), String(refCode)) : null
    // Tracking-link / utm attribution — re-resolved against this event; an RSVP
    // counts as a (zero-revenue) sale on the link.
    const attribution = await resolveOrderAttribution(String(eventId), rawAttribution, promoter?.code || null)

    // Plus-ones named on a free claim (lib/events/approval). Optional: a plain
    // quantity claim is unchanged. When sent, they ARE the extra tickets, so the
    // quantity is 1 + plus-ones and must fit the event's allowance.
    let plusOnes: PlusOne[] = []
    if (rawPlusOnes !== undefined && rawPlusOnes !== null) {
      const parsed = parseAttendInput({ plusOnes: rawPlusOnes }, eventAllowedPlusOnes(event), (p) => normalizePhone(p))
      if (!parsed.ok) return fail(parsed.error, parsed.code, 400)
      plusOnes = parsed.plusOnes
      if (plusOnes.length > 0 && (useSelections || ticketQuantity !== 1 + plusOnes.length)) {
        return fail('The ticket count must be you plus your plus-ones.', 'plus_ones_quantity_mismatch', 400)
      }
    }

    // Registration questions (lib/registration-questions): every required answer,
    // for the order and for each ticket, before anything is issued.
    const registrationQuestions = eventQuestions(event)
    const registrationAnswers = registrationQuestions.length > 0
      ? validateRegistrationAnswers(registrationQuestions, rawRegistrationAnswers, ticketQuantity)
      : null
    if (registrationAnswers && !registrationAnswers.ok) {
      return NextResponse.json(
        { error: registrationAnswers.error, code: registrationAnswers.code, errors: registrationAnswers.errors },
        { status: 400 }
      )
    }

    // The tier resolution, price gate, one-claim lock, inventory reservation,
    // ticket creation, delivery and notifications are shared with approval lists
    // (lib/tickets/free-claim-issue), so the two can never drift apart.
    const outcome = await issueFreeClaim(
      {
        eventId: String(eventId),
        event,
        identity,
        ticketQuantity,
        selections: requestedSelections,
        tierId: tierId || null,
        promo,
        promoter,
        attribution,
      },
      // A name per ticket (lib/tickets/holder-names); none from older clients.
      { plusOnes, holderNames: readHolderNames(rawHolderNames, ticketQuantity) }
    )
    if (!outcome.ok) return fail(outcome.error, outcome.code, outcome.status)
    if (outcome.kind === 'existing') {
      // Nothing was issued: the claimant already holds this event's free claim.
      // `success` / `tickets` / `count` / `message` are the shipped shape (older
      // clients parse them); `alreadyClaimed` + `code` are additive and let a
      // current client say "you already have N tickets" instead of "you got N".
      return NextResponse.json({
        success: true,
        alreadyClaimed: true,
        code: 'already_claimed',
        tickets: outcome.tickets,
        count: outcome.tickets.length,
        message: 'You already claimed a ticket for this event.',
      })
    }
    const { tickets: createdTickets, claims, promoApplied } = outcome
    // The answers ride on the tickets just issued (server-side only). The tickets
    // exist already, so a failed write is logged rather than failing the claim.
    if (registrationAnswers && registrationAnswers.ok && registrationAnswers.any) {
      await saveAnswersForTickets({
        eventId: String(eventId),
        organizerId: String(event.organizer_id || ''),
        userId: identity.id,
        buyerEmail: identity.email || null,
        ticketIds: createdTickets.map((t: any) => String(t?.id || '')),
        answers: registrationAnswers,
      }).catch((err: any) => console.error('[claim-free] registration answers not saved', err?.message || err))
    }
    console.log('=== SUCCESS ===')
    // What was actually issued (a single-type claim above a type's limit is clamped).
    const issuedCount = createdTickets.length || ticketQuantity
    // `issued` says exactly what was created, per tier — a multi-tier claim's
    // caller must be able to see which tiers it actually got, not just a count.
    // Additive only: `success` / `tickets` / `count` / `message` keep the shape
    // and the wording shipped clients (mobile build 10) already parse.
    return NextResponse.json({
      success: true,
      tickets: createdTickets,
      count: issuedCount,
      issued: claims.map((c) => ({
        tierId: c.tierId || null,
        tierName: c.tierName,
        quantity: c.quantity,
      })),
      // Additive: tells the caller a promo (not a 0-price tier) paid for this claim.
      promoApplied,
      // A guest has no /tickets page to be sent to — hand back their own signed link.
      ...(identity.guestToken ? { guestTicketUrl: guestTicketUrl(identity.guestToken) } : {}),
      message:
        event.pay_at_door === true
          ? `${issuedCount} spot${issuedCount !== 1 ? 's' : ''} reserved. Pay at the door.`
          : `${issuedCount} free ticket${issuedCount !== 1 ? 's' : ''} claimed successfully!`
    })
  } catch (error: any) {
    console.error('Claim free ticket error:', error)
    return fail(error.message || 'Failed to claim free ticket', 'server_error', 500)
  }
}
