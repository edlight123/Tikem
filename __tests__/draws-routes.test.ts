/**
 * Draws: entries, bonus entries, the draw, confirmation, close and expiry, run
 * through the REAL route handlers against an in-memory Firestore. Issuance is
 * the real issueFreeClaim; only the inventory transaction, delivery, email and
 * push are stubbed. Spec: docs/specs/draws-and-bonus-entries.md.
 *
 * @jest-environment node
 */

import { FakeFirestore } from './helpers/fakeFirestore'

class Db extends FakeFirestore {
  ref(path: string): any {
    const base = super.ref(path)
    base.create = async (data: any) => {
      if (this.store.has(path)) {
        const err: any = new Error('6 ALREADY_EXISTS: Document already exists')
        err.code = 6
        throw err
      }
      this.store.set(path, { ...data })
    }
    return base
  }
}

const state: any = {
  db: new Db(),
  user: null as any,
  seatsLeft: 50 as number | null,
  reserveResult: { ok: true, reservationId: 'r1' } as any,
  notifications: [] as any[],
  pushes: [] as any[],
  emails: [] as any[],
}

jest.mock('@/lib/firebase/admin', () => ({
  get adminDb() {
    return state.db
  },
}))
jest.mock('@/lib/auth', () => ({ getCurrentUser: jest.fn(async () => state.user) }))
jest.mock('firebase-admin/firestore', () => ({ FieldValue: { serverTimestamp: () => 'TS' } }))
jest.mock('@/lib/events/access-guard', () => ({ hasEventAccess: jest.fn(async () => true) }))
jest.mock('@/lib/waitlist', () => ({ seatsLeftNow: jest.fn(async () => state.seatsLeft) }))
jest.mock('@/lib/tickets/inventory', () => {
  const actual = jest.requireActual('@/lib/tickets/inventory')
  return {
    buildTierSoldIncrements: actual.buildTierSoldIncrements,
    reserveInventoryAtomic: jest.fn(async () => state.reserveResult),
    releaseInventoryReservation: jest.fn(async () => {}),
  }
})
jest.mock('@/lib/tickets/confirmation', () => ({
  sendTicketConfirmation: jest.fn(async () => ({ emailSent: true, smsSent: false, whatsappSent: false })),
}))
jest.mock('@/lib/notifications/helpers', () => ({
  createNotification: jest.fn(async (userId: string, type: string, title: string, message: string, url: string) => {
    state.notifications.push({ userId, type, title, message, url })
    return 'n1'
  }),
  notifyTicketPurchase: jest.fn(async () => {}),
  notifyOrganizerTicketSale: jest.fn(async () => {}),
}))
jest.mock('@/lib/notification-triggers', () => ({
  sendPushNotification: jest.fn(async (userId: string, title: string) => {
    state.pushes.push({ userId, title })
  }),
}))
jest.mock('@/lib/email', () => ({
  sendEmail: jest.fn(async (p: any) => {
    state.emails.push(p)
    return { success: true }
  }),
}))
jest.mock('@/lib/email-kit/recipient', () => ({ resolveEmailLang: jest.fn(async () => 'en') }))
jest.mock('@/lib/promoters', () => ({ recordPromoterSale: jest.fn(), resolvePromoterCode: jest.fn(async () => null) }))
jest.mock('@/lib/tracking-links', () => ({
  recordAttributedSale: jest.fn(),
  resolveOrderAttribution: jest.fn(async () => null),
}))
jest.mock('@/lib/invites/server', () => ({ recordInvitePurchase: jest.fn(async () => {}) }))

import * as guestRoute from '@/app/api/events/[id]/attend-request/route'
import * as confirmRoute from '@/app/api/events/[id]/attend-request/confirm/route'
import * as orgRoute from '@/app/api/organizer/events/[id]/requests/route'
import { expireDrawSelections } from '@/lib/draws/server'

const EVENT = 'evt1'
const ORGANIZER = { id: 'org1', email: 'org@x.com', full_name: 'Org', role: 'organizer' }
const guest = (n: number) => ({ id: `g${n}`, email: `g${n}@x.com`, full_name: `Guest ${n}`, role: 'attendee' })

function seedEvent(extra: Record<string, any> = {}) {
  state.db.store.set(`events/${EVENT}`, {
    title: 'Networking at El Rancho',
    organizer_id: 'org1',
    currency: 'HTG',
    country: 'HT',
    is_published: true,
    status: 'published',
    start_datetime: '2099-09-01T18:00:00.000Z',
    requires_approval: true,
    selection_mode: 'draw',
    draw_confirm_hours: 3,
    plus_ones_max: 0,
    ...extra,
  })
  state.db.store.set(`ticket_tiers/t1`, { event_id: EVENT, is_active: true, name: 'RSVP', price: 0 })
}

const ctx = () => ({ params: Promise.resolve({ id: EVENT }) })
const post = (body?: any) =>
  new Request('http://x/api', { method: 'POST', body: body === undefined ? undefined : JSON.stringify(body) })

async function enter(user: any, body: any = {}) {
  state.user = user
  const res = await guestRoute.POST(post(body), ctx())
  return { status: res.status, body: await res.json() }
}
async function mine(user: any) {
  state.user = user
  const res = await guestRoute.GET(new Request('http://x/api'), ctx())
  return { status: res.status, body: await res.json() }
}
async function host(body: any) {
  state.user = ORGANIZER
  const res = await orgRoute.POST(post(body), ctx())
  return { status: res.status, body: await res.json() }
}
async function panel() {
  state.user = ORGANIZER
  const res = await orgRoute.GET(new Request('http://x/api'), ctx())
  return { status: res.status, body: await res.json() }
}
async function confirm(user: any) {
  state.user = user
  const res = await confirmRoute.POST(post(), ctx())
  return { status: res.status, body: await res.json() }
}
const entry = (uid: string) => state.db.store.get(`attend_requests/${EVENT}__${uid}`)
const tickets = () => state.db.docsIn('tickets').map(([, d]: any) => d)

beforeEach(() => {
  state.db = new Db()
  state.user = null
  state.seatsLeft = 50
  state.reserveResult = { ok: true, reservationId: 'r1' }
  state.notifications = []
  state.pushes = []
  state.emails = []
  seedEvent()
})

describe('entering', () => {
  it('creates a pending entry with a personal code, counts it, and does not push the host', async () => {
    const r = await enter(guest(1))
    expect(r.status).toBe(201)
    expect(r.body.request).toMatchObject({ status: 'pending', entries: 1, bonus_entries: 0 })
    expect(r.body.request.ref_code).toMatch(/^[2-9A-Z]{8}$/)
    expect(state.notifications).toHaveLength(0)
    expect(state.pushes).toHaveLength(0)
    const me = await mine(guest(1))
    expect(me.body.draw).toMatchObject({ open: true, confirmHours: 3, bonusMax: 5, entrants: 1 })
  })

  it('refuses entries after draw_closes_at', async () => {
    seedEvent({ draw_closes_at: '2000-01-01T00:00:00.000Z' })
    const r = await enter(guest(1))
    expect(r.status).toBe(409)
    expect(r.body.code).toBe('draw_closed')
  })

  it('a friend entering through your link gives you a bonus entry (once, capped at 5)', async () => {
    const first = await enter(guest(1))
    const code = first.body.request.ref_code
    await enter(guest(2), { drawRef: code.toLowerCase() })
    expect(entry('g1').bonus_entries).toBe(1)
    expect(entry('g2').referred_by).toBe(`${EVENT}__g1`)
    expect(state.notifications).toEqual([expect.objectContaining({ userId: 'g1', type: 'draw_bonus_entry' })])

    // Cancel and re-enter with the same link: no second credit.
    state.user = guest(2)
    await guestRoute.DELETE(new Request('http://x/api', { method: 'DELETE' }), ctx())
    await enter(guest(2), { drawRef: code })
    expect(entry('g1').bonus_entries).toBe(1)

    for (let n = 3; n <= 9; n++) await enter(guest(n), { drawRef: code })
    expect(entry('g1').bonus_entries).toBe(5)
    expect((await mine(guest(1))).body.request.entries).toBe(6)
  })

  it('your own link does not credit you', async () => {
    const first = await enter(guest(1))
    state.user = guest(1)
    await guestRoute.DELETE(new Request('http://x/api', { method: 'DELETE' }), ctx())
    await enter(guest(1), { drawRef: first.body.request.ref_code })
    expect(entry('g1').bonus_entries).toBe(0)
  })
})

describe('the draw', () => {
  it('picks at most the seats left, notifies winners by push, in-app and email, and logs the run', async () => {
    for (let n = 1; n <= 10; n++) await enter(guest(n))
    state.seatsLeft = 4
    const r = await host({ action: 'draw' })
    expect(r.status).toBe(200)
    expect(r.body.picked).toBe(4)
    const picked = Array.from({ length: 10 }, (_, i) => entry(`g${i + 1}`)).filter((d) => d.status === 'selected')
    expect(picked).toHaveLength(4)
    expect(picked[0].confirm_by).toBe(r.body.confirmBy)
    expect(state.emails).toHaveLength(4)
    expect(state.emails[0].subject).toBe('You were picked for Networking at El Rancho')
    expect(state.pushes.filter((p: any) => p.title.startsWith('You were picked'))).toHaveLength(4)
    const runs = state.db.docsIn('draw_runs').map(([, d]: any) => d)
    expect(runs).toEqual([expect.objectContaining({ event_id: EVENT, pool_size: 10, winner_ids: expect.any(Array) })])
    expect(runs[0].winner_ids).toHaveLength(4)

    // Live picks hold their seats: a second draw with 4 seats left has none to give.
    const again = await host({ action: 'draw' })
    expect(again.status).toBe(409)
    expect(again.body.code).toBe('no_tickets_available')
    const p = await panel()
    expect(p.body.draw).toMatchObject({ entrants: 10, pending: 6, selected: 4, seatsAvailable: 0 })
  })

  it('needs a count when the event has no seat limit', async () => {
    await enter(guest(1))
    state.seatsLeft = null
    expect((await host({ action: 'draw' })).body.code).toBe('draw_count_required')
    expect((await host({ action: 'draw', count: 1 })).body.picked).toBe(1)
  })

  it('refuses on an approval event that is not a draw', async () => {
    seedEvent({ selection_mode: 'host' })
    expect((await host({ action: 'draw' })).body.code).toBe('draw_not_enabled')
  })
})

describe('confirming', () => {
  it('the winner confirms and gets a ticket; a loser cannot', async () => {
    await enter(guest(1))
    await enter(guest(2))
    state.seatsLeft = 1
    await host({ action: 'draw' })
    const winner = entry('g1').status === 'selected' ? guest(1) : guest(2)
    const loser = winner.id === 'g1' ? guest(2) : guest(1)

    const no = await confirm(loser)
    expect(no.status).toBe(409)
    expect(no.body.code).toBe('draw_not_picked')

    const yes = await confirm(winner)
    expect(yes.status).toBe(200)
    expect(yes.body.request.status).toBe('approved')
    expect(entry(winner.id)).toMatchObject({ status: 'approved', decided_by: 'draw' })
    expect(tickets()).toHaveLength(1)
    expect(tickets()[0]).toMatchObject({ approval_request_id: `${EVENT}__${winner.id}` })

    // Twice is fine: no second ticket.
    expect((await confirm(winner)).status).toBe(200)
    expect(tickets()).toHaveLength(1)
  })

  it('after the window it is refused, and the sweep expires it and frees the seat', async () => {
    await enter(guest(1))
    state.seatsLeft = 1
    await host({ action: 'draw' })
    const d = entry('g1')
    state.db.store.set(`attend_requests/${EVENT}__g1`, { ...d, confirm_by: '2000-01-01T00:00:00.000Z' })

    const late = await confirm(guest(1))
    expect(late.body.code).toBe('draw_window_passed')
    expect(tickets()).toHaveLength(0)
    expect((await mine(guest(1))).body.request.status).toBe('expired')

    const swept = await expireDrawSelections()
    expect(swept.expired).toBe(1)
    expect(entry('g1').status).toBe('expired')
    expect(state.notifications.some((n: any) => n.type === 'draw_expired')).toBe(true)
    expect((await panel()).body.draw.seatsAvailable).toBe(1)
  })

  it('a winner can give their spot back', async () => {
    await enter(guest(1))
    state.seatsLeft = 1
    await host({ action: 'draw' })
    state.user = guest(1)
    const res = await guestRoute.DELETE(new Request('http://x/api', { method: 'DELETE' }), ctx())
    expect(res.status).toBe(200)
    expect(entry('g1').status).toBe('cancelled')
  })

  it('a failed issuance keeps the pick so they can retry', async () => {
    await enter(guest(1))
    state.seatsLeft = 1
    await host({ action: 'draw' })
    state.reserveResult = { ok: false, code: 'no_tickets_available', error: 'Sold out' }
    const r = await confirm(guest(1))
    expect(r.status).toBeGreaterThanOrEqual(400)
    expect(entry('g1')).toMatchObject({ status: 'selected', last_error: expect.any(String) })
  })
})

describe('closing', () => {
  it('tells everyone still waiting and stops new entries', async () => {
    for (let n = 1; n <= 3; n++) await enter(guest(n))
    state.seatsLeft = 1
    await host({ action: 'draw' })
    const r = await host({ action: 'close_draw' })
    expect(r.body.notSelected).toBe(2)
    expect(state.notifications.filter((n: any) => n.type === 'draw_not_selected')).toHaveLength(2)
    expect(state.db.store.get(`events/${EVENT}`).draw_closed).toBe(true)
    const late = await enter(guest(9))
    expect(late.body.code).toBe('draw_closed')
    // An existing entrant still reads their entry back.
    expect((await enter(guest(2))).status).toBe(200)
  })
})
