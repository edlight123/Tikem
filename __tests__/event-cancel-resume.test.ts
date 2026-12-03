/** @jest-environment node */
/**
 * A cancellation that cannot finish inside one request: the request refunds in
 * batches until its budget runs out, the resume cron finishes the rest, and no
 * combination of request, second tap and cron ever refunds or notifies twice.
 * Real cancel + refund mechanics over an in-memory Firestore; Stripe is mocked
 * with idempotency keys honoured the way Stripe does.
 */

import { FakeFirestore, type Doc } from './helpers/fakeFirestore'

const db = new FakeFirestore()
jest.mock('@/lib/firebase/admin', () => ({
  get adminDb() {
    return db
  },
}))

const sendEmail = jest.fn(async (_args: any) => ({ success: true }))
jest.mock('@/lib/email', () => ({ sendEmail: (args: any) => sendEmail(args) }))
jest.mock('@/lib/notification-triggers', () => ({ sendPushNotification: jest.fn(async () => undefined) }))

/** Refunds Stripe actually made, keyed by idempotency key (a replayed key returns the first refund). */
const stripeRefunds = new Map<string, { id: string; payment_intent: string; amount: number }>()
const stripeRefundsCreate = jest.fn(async (params: any, opts?: any) => {
  const key = opts?.idempotencyKey
  if (key && stripeRefunds.has(key)) return stripeRefunds.get(key)
  const refund = { id: `re_${stripeRefunds.size + 1}`, payment_intent: params.payment_intent, amount: params.amount }
  stripeRefunds.set(key || refund.id, refund)
  return refund
})
jest.mock('stripe', () =>
  jest.fn(() => ({
    refunds: { create: (...args: any[]) => (stripeRefundsCreate as any)(...args) },
    paymentIntents: { retrieve: async (id: string) => ({ id, transfer_data: null }) },
  }))
)

import { cancelEventWithRefunds, classifyCancelTicket, STALE_CLAIM_MS } from '@/lib/events/cancel'
import { GET as resumeCron } from '@/app/api/cron/resume-cancellations/route'

const admin = { id: 'admin_1', email: 'admin@example.com', isAdmin: true }
const N = 12

function seed() {
  db.store.clear()
  stripeRefunds.clear()
  db.write('events/ev1', { title: 'Big Night', organizer_id: 'org_1', status: 'published', currency: 'CAD', country: 'CA' })
  for (let i = 0; i < N; i++) {
    db.write(`users/buyer_${i}`, { email: `buyer${i}@example.com`, language: 'en' })
    db.write(`tickets/t_${i}`, {
      event_id: 'ev1',
      attendee_id: `buyer_${i}`,
      user_id: `buyer_${i}`,
      status: 'valid',
      price_paid: 20,
      currency: 'CAD',
      charged_amount: 22,
      charged_currency: 'CAD',
      payment_method: 'stripe',
      payment_id: `pi_${i}`,
    })
  }
}

/** Firestore runs transactions serializably; the fake does not, so line them up. */
function serializeTransactions() {
  const real = db.runTransaction.bind(db)
  let chain: Promise<unknown> = Promise.resolve()
  return jest.spyOn(db, 'runTransaction').mockImplementation(((fn: any) => {
    const next = chain.then(() => real(fn))
    chain = next.catch(() => undefined)
    return next
  }) as any)
}

function cronRequest() {
  return new Request('http://localhost/api/cron/resume-cancellations', {
    headers: { authorization: 'Bearer cron_test_secret' },
  })
}

const event = () => db.store.get('events/ev1') as Doc
const ticket = (id: string) => db.store.get(`tickets/${id}`) as Doc
/** Distinct refunds Stripe made per PaymentIntent. */
function refundsPerIntent(): Record<string, number> {
  const out: Record<string, number> = {}
  for (const r of stripeRefunds.values()) out[r.payment_intent] = (out[r.payment_intent] || 0) + 1
  return out
}
function emailsPerRecipient(): Record<string, number> {
  const out: Record<string, number> = {}
  for (const [a] of sendEmail.mock.calls) out[a.to] = (out[a.to] || 0) + 1
  return out
}

let txSpy: jest.SpyInstance | null = null
beforeEach(() => {
  process.env.STRIPE_SECRET_KEY = 'sk_test_123'
  process.env.CRON_SECRET = 'cron_test_secret'
  seed()
  sendEmail.mockClear()
  stripeRefundsCreate.mockClear()
  txSpy = serializeTransactions()
  jest.spyOn(console, 'warn').mockImplementation(() => {})
  jest.spyOn(console, 'info').mockImplementation(() => {})
})
afterEach(() => {
  jest.restoreAllMocks()
  txSpy = null
})

describe('a cancellation that times out part-way', () => {
  it('stops at its budget with the event in progress, then the cron finishes it once', async () => {
    // A fake clock: every Stripe call costs one second, the request may spend five.
    let clock = 1_000_000
    stripeRefundsCreate.mockImplementation(async (params: any, opts?: any) => {
      clock += 1000
      const key = opts?.idempotencyKey
      if (key && stripeRefunds.has(key)) return stripeRefunds.get(key)!
      const refund = { id: `re_${stripeRefunds.size + 1}`, payment_intent: params.payment_intent, amount: params.amount }
      stripeRefunds.set(key, refund)
      return refund
    })

    const first = await cancelEventWithRefunds({
      eventId: 'ev1',
      actor: admin,
      reason: 'Storm',
      budgetMs: 5000,
      now: () => clock,
    })

    // One batch of five went through before the budget ran out.
    expect(first.cancelState).toBe('in_progress')
    expect(first.refundsSucceeded).toBe(5)
    expect(event()).toMatchObject({
      status: 'cancelled',
      payouts_frozen: true,
      cancel_state: 'in_progress',
      cancel_progress: { total: N, done: 5, remaining: N - 5 },
    })
    const live = Array.from({ length: N }, (_, i) => ticket(`t_${i}`)).filter((t) => t.status === 'valid')
    expect(live).toHaveLength(N - 5)
    // The lease is released, so the cron can take over at once.
    expect(event().cancel_lease_id).toBeNull()

    const res = await resumeCron(cronRequest())
    expect(res.status).toBe(200)
    const body = await res.json()
    expect(body.results[0]).toMatchObject({ eventId: 'ev1', state: 'done', refunded: N - 5, remaining: 0 })

    expect(event()).toMatchObject({ cancel_state: 'done', payouts_frozen: true, cancel_progress: { done: N, remaining: 0 } })
    for (let i = 0; i < N; i++) {
      expect(ticket(`t_${i}`)).toMatchObject({ status: 'refunded', refund_status: 'approved', cancel_notice: 'refunded' })
    }
    // Every buyer refunded exactly once and told exactly once.
    expect(Object.values(refundsPerIntent())).toEqual(Array(N).fill(1))
    expect(Object.values(emailsPerRecipient())).toEqual(Array(N).fill(1))
    expect(Object.keys(emailsPerRecipient())).toHaveLength(N)
    // Payouts stay held after the sweep is done.
    expect(db.store.get('event_earnings/ev1')).toMatchObject({ settlementStatus: 'cancelled', availableToWithdraw: 0 })

    // A later cron run finds nothing to do.
    stripeRefundsCreate.mockClear()
    sendEmail.mockClear()
    const again = await (await resumeCron(cronRequest())).json()
    expect(again.events).toBe(0)
    expect(stripeRefundsCreate).not.toHaveBeenCalled()
    expect(sendEmail).not.toHaveBeenCalled()
  })

  it('replays a refund a dead run claimed under the same idempotency key, and tells the buyer once', async () => {
    // The previous run died after Stripe refunded t_0 but before recording it
    // or telling the buyer: the ticket is still 'processing', 20 minutes old.
    const claimedAt = new Date(Date.now() - STALE_CLAIM_MS - 5 * 60_000).toISOString()
    stripeRefunds.set('tikem-ticket-refund-t_0', { id: 're_ghost', payment_intent: 'pi_0', amount: 2200 })
    db.write('events/ev1', { status: 'cancelled', cancel_state: 'in_progress', cancelled_by_admin: true, cancel_notices_tracked: true, payouts_frozen: true }, { merge: true })
    db.write('tickets/t_0', { refund_status: 'processing', refund_claimed_at: claimedAt, refund_claimed_by: 'admin_1' }, { merge: true })
    expect(classifyCancelTicket(ticket('t_0'), Date.now())).toBe('stale_claim')

    const body = await (await resumeCron(cronRequest())).json()
    expect(body.results[0]).toMatchObject({ state: 'done' })

    const t0Calls = stripeRefundsCreate.mock.calls.filter(([p]) => p.payment_intent === 'pi_0')
    expect(t0Calls).toHaveLength(1)
    expect(t0Calls[0][1]).toEqual({ idempotencyKey: 'tikem-ticket-refund-t_0' })
    // Stripe returned the first refund; no second one was made.
    expect(refundsPerIntent().pi_0).toBe(1)
    expect(ticket('t_0')).toMatchObject({ status: 'refunded', refund_status: 'approved', refund_id: 're_ghost' })
    expect(emailsPerRecipient()['buyer0@example.com']).toBe(1)
  })

  it('leaves a claim too old to replay to reconciliation instead of refunding it again', async () => {
    const claimedAt = new Date(Date.now() - 30 * 3_600_000).toISOString()
    db.write('events/ev1', { status: 'cancelled', cancel_state: 'in_progress', cancelled_by_admin: true, payouts_frozen: true }, { merge: true })
    db.write('tickets/t_0', { refund_status: 'processing', refund_claimed_at: claimedAt }, { merge: true })

    await resumeCron(cronRequest())
    expect(stripeRefundsCreate.mock.calls.some(([p]) => p.payment_intent === 'pi_0')).toBe(false)
    expect(db.store.get('refund_reconciliation/t_0')).toMatchObject({ eventId: 'ev1', resolved: false })
    expect(event().cancel_state).toBe('done')
  })

  it('keeps retrying a failed refund on the next cron run until it goes through', async () => {
    let failing = true
    stripeRefundsCreate.mockImplementation(async (params: any, opts?: any) => {
      if (failing && params.payment_intent === 'pi_3') throw new Error('stripe down')
      const key = opts?.idempotencyKey
      if (key && stripeRefunds.has(key)) return stripeRefunds.get(key)!
      const refund = { id: `re_${stripeRefunds.size + 1}`, payment_intent: params.payment_intent, amount: params.amount }
      stripeRefunds.set(key, refund)
      return refund
    })
    jest.spyOn(console, 'error').mockImplementation(() => {})

    const first = await cancelEventWithRefunds({ eventId: 'ev1', actor: admin, reason: 'Storm' })
    expect(first.cancelState).toBe('in_progress')
    expect(ticket('t_3')).toMatchObject({ status: 'refund_pending', refund_status: 'failed', cancel_notice: 'pending' })
    expect(event().cancel_progress).toMatchObject({ remaining: 1, failed: 1 })

    failing = false
    await resumeCron(cronRequest())
    expect(event().cancel_state).toBe('done')
    expect(ticket('t_3')).toMatchObject({ status: 'refunded', cancel_notice: 'refunded' })
    // Told twice in all: "pending", then the refund itself. Nobody else twice.
    expect(emailsPerRecipient()['buyer3@example.com']).toBe(2)
    expect(Object.entries(emailsPerRecipient()).filter(([to, n]) => to !== 'buyer3@example.com' && n !== 1)).toEqual([])
    expect(Object.values(refundsPerIntent())).toEqual(Array(N).fill(1))
  })
})

describe('double invocation', () => {
  it('two cancel requests and the cron racing each other refund and notify every buyer once', async () => {
    const [a, b] = await Promise.all([
      cancelEventWithRefunds({ eventId: 'ev1', actor: admin, reason: 'Storm' }),
      cancelEventWithRefunds({ eventId: 'ev1', actor: admin, reason: 'Storm' }),
      resumeCron(cronRequest()),
    ])
    // At most one of them did the sweep; the other was told it is running.
    expect([a.busy, b.busy].filter(Boolean).length).toBeGreaterThanOrEqual(1)
    // Whatever was left (if anything), one more cron run finishes it.
    await resumeCron(cronRequest())

    expect(event().cancel_state).toBe('done')
    expect(Object.values(refundsPerIntent())).toEqual(Array(N).fill(1))
    expect(stripeRefundsCreate).toHaveBeenCalledTimes(N)
    expect(Object.values(emailsPerRecipient())).toEqual(Array(N).fill(1))
  })

  it('without the lease (it expired mid-run), the ticket and notice claims still stop a double refund', async () => {
    db.write('events/ev1', { status: 'cancelled', cancel_state: 'in_progress', cancelled_by_admin: true, cancel_notices_tracked: true, payouts_frozen: true }, { merge: true })
    // Force both runs past the lease: each sees it free.
    const realSet = db.write.bind(db)
    jest.spyOn(db, 'write').mockImplementation(((path: string, data: Doc, opts?: any) => {
      if (path === 'events/ev1' && data && 'cancel_lease_id' in data && data.cancel_lease_id) {
        return realSet(path, { ...data, cancel_lease_until: new Date(0).toISOString() }, opts)
      }
      return realSet(path, data, opts)
    }) as any)

    const { resumeEventCancellation } = await import('@/lib/events/cancel')
    const deadlineAt = Date.now() + 60_000
    const [x, y] = await Promise.all([
      resumeEventCancellation('ev1', { deadlineAt }),
      resumeEventCancellation('ev1', { deadlineAt }),
    ])
    expect(x.busy || y.busy).toBeFalsy()
    expect(Object.values(refundsPerIntent())).toEqual(Array(N).fill(1))
    // Each ticket claimed once; the loser of each race saw it in flight or done.
    expect(x.refundsSucceeded + y.refundsSucceeded).toBe(N)
    expect(Object.values(emailsPerRecipient())).toEqual(Array(N).fill(1))
  })
})
