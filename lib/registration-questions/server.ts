/**
 * Server side of registration questions (lib/registration-questions/questions.ts):
 * staging a paid order's answers before the card sheet opens, writing them on the
 * tickets, and reading them back for the organizer, the door and the attendee.
 *
 *   registration_answers/{ticketId}
 *     { ticket_id, event_id, organizer_id, user_id, buyer_email, attendee_index,
 *       answers: StoredAnswer[], created_at, updated_at }
 *   registration_answers_pending/{id}
 *     { event_id, user_id, order: StoredAnswer[], attendees: StoredAnswer[][],
 *       expires_at }   (TTL on expires_at; deleted once the tickets carry them)
 *
 * Admin SDK only. firestore.rules lets a client READ an answers doc only as its
 * registrant or as the event's organizer side; nobody writes them but this file.
 */
import { adminDb } from '@/lib/firebase/admin'
import {
  answersForTicket,
  readStoredAnswers,
  type StoredAnswer,
} from '@/lib/registration-questions/questions'

export const REGISTRATION_ANSWERS_COLLECTION = 'registration_answers'
export const PENDING_ANSWERS_COLLECTION = 'registration_answers_pending'
/** Metadata key the staged answers ride under on the PaymentIntent. */
export const PENDING_ANSWERS_METADATA_KEY = 'regAnswersId'
/** Abandoned checkouts' answers are swept by Firestore TTL after this. */
export const PENDING_ANSWERS_TTL_MS = 7 * 24 * 60 * 60 * 1000

export interface ValidatedOrderAnswers {
  order: StoredAnswer[]
  attendees: StoredAnswer[][]
}

export interface AnswerDoc {
  ticketId: string
  eventId: string
  userId: string
  answers: StoredAnswer[]
  createdAt: string | null
}

const lowerEmail = (e: unknown) => String(e || '').trim().toLowerCase() || null

/**
 * Stage a paid order's validated answers before its PaymentIntent exists.
 * Returns the id fulfillment reads back from the intent's metadata.
 */
export async function stagePendingAnswers(input: {
  eventId: string
  userId: string
  buyerEmail?: string | null
  answers: ValidatedOrderAnswers
  now?: Date
}): Promise<string> {
  const now = input.now || new Date()
  const ref = adminDb.collection(PENDING_ANSWERS_COLLECTION).doc()
  await ref.set({
    event_id: input.eventId,
    user_id: input.userId,
    buyer_email: lowerEmail(input.buyerEmail),
    order: input.answers.order,
    // Firestore has no nested arrays: one map per ticket.
    attendees: input.answers.attendees.map((list) => ({ answers: list })),
    created_at: now.toISOString(),
    expires_at: new Date(now.getTime() + PENDING_ANSWERS_TTL_MS),
  })
  return ref.id
}

/** Write an order's answers onto its tickets (idempotent: one doc per ticket id). */
export async function saveAnswersForTickets(input: {
  eventId: string
  organizerId: string
  userId: string
  buyerEmail?: string | null
  ticketIds: string[]
  answers: ValidatedOrderAnswers
  now?: Date
}): Promise<number> {
  const nowIso = (input.now || new Date()).toISOString()
  const batch = adminDb.batch()
  let written = 0
  input.ticketIds.forEach((ticketId, index) => {
    const answers = answersForTicket(input.answers, index)
    if (!ticketId || answers.length === 0) return
    batch.set(adminDb.collection(REGISTRATION_ANSWERS_COLLECTION).doc(ticketId), {
      ticket_id: ticketId,
      event_id: input.eventId,
      organizer_id: input.organizerId || '',
      user_id: input.userId,
      buyer_email: lowerEmail(input.buyerEmail),
      attendee_index: index,
      answers,
      created_at: nowIso,
      updated_at: nowIso,
    })
    written++
  })
  if (written > 0) await batch.commit()
  return written
}

/**
 * Fulfillment: move a paid order's staged answers onto its tickets, then drop
 * the staging doc. Safe to run twice (a retried webhook): a missing staging doc
 * means it already ran.
 */
export async function attachPendingAnswers(input: {
  pendingId: string
  eventId: string
  organizerId: string
  userId: string
  ticketIds: string[]
}): Promise<{ written: number }> {
  const id = String(input.pendingId || '').trim()
  if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return { written: 0 }
  const ref = adminDb.collection(PENDING_ANSWERS_COLLECTION).doc(id)
  const snap = await ref.get()
  if (!snap.exists) return { written: 0 }
  const data = snap.data() || {}
  // The staged answers belong to this event's order only.
  if (String(data.event_id || '') !== input.eventId) return { written: 0 }
  const answers: ValidatedOrderAnswers = {
    order: readStoredAnswers(data.order),
    attendees: (Array.isArray(data.attendees) ? data.attendees : []).map((row: any) => readStoredAnswers(row?.answers)),
  }
  const written = await saveAnswersForTickets({
    eventId: input.eventId,
    organizerId: input.organizerId,
    userId: input.userId,
    buyerEmail: data.buyer_email || null,
    ticketIds: input.ticketIds,
    answers,
  })
  await ref.delete()
  return { written }
}

function toAnswerDoc(id: string, data: Record<string, any>): AnswerDoc {
  return {
    ticketId: String(data.ticket_id || id),
    eventId: String(data.event_id || ''),
    userId: String(data.user_id || ''),
    answers: readStoredAnswers(data.answers),
    createdAt: typeof data.created_at === 'string' ? data.created_at : null,
  }
}

/** Every ticket's answers for one event, keyed by ticket id (organizer views, exports). */
export async function loadAnswersForEvent(eventId: string): Promise<Map<string, StoredAnswer[]>> {
  const out = new Map<string, StoredAnswer[]>()
  if (!eventId) return out
  const snap = await adminDb.collection(REGISTRATION_ANSWERS_COLLECTION).where('event_id', '==', eventId).get()
  for (const d of snap.docs as any[]) {
    const doc = toAnswerDoc(d.id, d.data() || {})
    if (doc.answers.length > 0) out.set(doc.ticketId, doc.answers)
  }
  return out
}

/**
 * The answers the organizer marked "show at the door", for a ticket of
 * `eventId` (never another event's). Door staff see only these.
 */
export async function doorAnswersForTicket(eventId: string, ticketId: string): Promise<StoredAnswer[]> {
  if (!eventId || !ticketId) return []
  const snap = await adminDb.collection(REGISTRATION_ANSWERS_COLLECTION).doc(ticketId).get()
  if (!snap.exists) return []
  const doc = toAnswerDoc(snap.id, snap.data() || {})
  if (doc.eventId !== eventId) return []
  return doc.answers.filter((a) => a.show_at_door === true)
}

/** A guest's tickets moved onto their new account: so do their answers. */
export async function reassignAnswersOwner(ticketIds: string[], fromUserId: string, toUserId: string): Promise<void> {
  await Promise.all(
    ticketIds.map(async (ticketId) => {
      const ref = adminDb.collection(REGISTRATION_ANSWERS_COLLECTION).doc(ticketId)
      const snap = await ref.get()
      if (!snap.exists || String(snap.data()?.user_id || '') !== fromUserId) return
      await ref.set({ user_id: toUserId, updated_at: new Date().toISOString() }, { merge: true })
    })
  )
}
