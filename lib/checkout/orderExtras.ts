/**
 * ORDER EXTRAS for the Haiti rails (MonCash / NatCash over the MonCash Button
 * gateway, Sogepay): the registration answers and the name on each ticket that
 * the card route (create-payment-intent) also takes.
 *
 * The buyer answers before they are sent to the gateway, so the initiate route
 * validates here (a 400 refuses the order before any money moves) and stages
 * both server-side. The ids ride on the pending_transactions row; the shared
 * fulfillment (lib/tickets/fulfillment.ts fulfillPaidOrder) reads them back
 * when it writes the tickets:
 *
 *   pending_transactions.registration_answers_pending_id -> registration_answers_pending/{id}
 *   pending_transactions.holder_names_pending_id         -> ticket_holder_names_pending/{id}
 *
 * Both staging collections are server-only in firestore.rules and swept by a
 * TTL on expires_at.
 */
import { adminDb } from '@/lib/firebase/admin'
import { eventQuestions, validateRegistrationAnswers } from '@/lib/registration-questions/questions'
import { stagePendingAnswers } from '@/lib/registration-questions/server'
import {
  PENDING_HOLDER_NAMES_COLLECTION,
  holderNameQueue,
  readHolderNames,
} from '@/lib/tickets/holder-names'

/** How long a staged name list waits for its payment (same as staged answers). */
const HOLDER_NAMES_TTL_MS = 7 * 24 * 60 * 60 * 1000

export interface OrderExtrasFields {
  registration_answers_pending_id?: string
  holder_names_pending_id?: string
}

export type OrderExtrasOutcome =
  | { ok: true; fields: OrderExtrasFields }
  | { ok: false; status: number; body: { error: string; code: string; errors?: unknown } }

/**
 * Validate the order's registration answers against the event's STORED
 * questions and stage them, then stage the ticket holder names. Answers that
 * fail validation refuse the order; names are best effort (a failed stage only
 * means the tickets carry the buyer's name).
 */
export async function prepareOrderExtras(input: {
  event: Record<string, any>
  eventId: string
  userId: string
  buyerEmail?: string | null
  quantity: number
  rawRegistrationAnswers?: unknown
  rawHolderNames?: unknown
  logPrefix?: string
}): Promise<OrderExtrasOutcome> {
  const logPrefix = input.logPrefix || '[order-extras]'
  const fields: OrderExtrasFields = {}

  const questions = eventQuestions(input.event)
  if (questions.length > 0) {
    const answers = validateRegistrationAnswers(questions, input.rawRegistrationAnswers, input.quantity)
    if (!answers.ok) {
      return {
        ok: false,
        status: 400,
        body: { error: answers.error, code: answers.code, errors: answers.errors },
      }
    }
    if (answers.any) {
      try {
        fields.registration_answers_pending_id = await stagePendingAnswers({
          eventId: input.eventId,
          userId: input.userId,
          buyerEmail: input.buyerEmail || null,
          answers,
        })
      } catch (err: any) {
        console.error(`${logPrefix} registration answers not staged`, err?.message || err)
        return {
          ok: false,
          status: 503,
          body: { error: 'Could not save your registration answers. Please try again.', code: 'registration_answers_unsaved' },
        }
      }
    }
  }

  const names = readHolderNames(input.rawHolderNames, input.quantity)
  if (names.length > 0) {
    try {
      const ref = adminDb.collection(PENDING_HOLDER_NAMES_COLLECTION).doc()
      const now = new Date()
      await ref.set({
        event_id: input.eventId,
        user_id: input.userId,
        names,
        created_at: now.toISOString(),
        expires_at: new Date(now.getTime() + HOLDER_NAMES_TTL_MS),
      })
      fields.holder_names_pending_id = ref.id
    } catch (err: any) {
      console.error(`${logPrefix} holder names not staged`, err?.message || err)
    }
  }

  return { ok: true, fields }
}

/**
 * The staged names for an order, one per ticket index, given each index's tier.
 * Empty when there are none, they belong to another event, or they cannot be
 * read: the tickets then carry the buyer's name, as before.
 */
export async function loadHolderNamesByIndex(
  pendingId: unknown,
  eventId: string,
  tierIdsByIndex: Array<string | null | undefined>
): Promise<string[]> {
  const id = String(pendingId || '').trim()
  if (!id || !/^[A-Za-z0-9_-]{1,64}$/.test(id)) return []
  try {
    const snap = await adminDb.collection(PENDING_HOLDER_NAMES_COLLECTION).doc(id).get()
    const data = snap.exists ? (snap.data() as any) : null
    if (!data || String(data.event_id || '') !== String(eventId)) return []
    const take = holderNameQueue(readHolderNames(data.names, tierIdsByIndex.length))
    return tierIdsByIndex.map((tierId) => take(tierId))
  } catch (err: any) {
    console.warn('[order-extras] holder names unreadable', { pendingId: id, message: err?.message })
    return []
  }
}
