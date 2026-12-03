/**
 * GET /api/organizer/refunds: the org's refund REQUESTS across events, read-only.
 * The org's owner, its admins and managers, and platform admins read it; door
 * staff, removed members and strangers get 403; signed out gets 401. Paged with
 * an opaque cursor; organizer-initiated refunds are not requests.
 *
 * @jest-environment node
 */
import { FakeFirestore } from './helpers/fakeFirestore'

const fake = new FakeFirestore()
jest.mock('@/lib/firebase/admin', () => ({
  get adminDb() {
    return fake
  },
  adminAuth: {},
}))

let requestHeaders: Record<string, string> = {}
jest.mock('next/headers', () => ({
  headers: async () => ({ get: (name: string) => requestHeaders[name.toLowerCase()] ?? null }),
  cookies: async () => ({ get: () => undefined }),
}))

let currentUser: any = null
jest.mock('@/lib/auth', () => ({ getCurrentUser: async () => currentUser }))

import { GET } from '@/app/api/organizer/refunds/route'
import { decodeCursor, encodeCursor, mapStoredStatus, paginate } from '@/lib/organizer/refundRequests'

const OWNER = { id: 'owner1', role: 'organizer' }
const ADMIN_MEMBER = { id: 'adm1', role: 'attendee' }
const MANAGER = { id: 'mgr1', role: 'attendee' }
const STAFF = { id: 'staff1', role: 'attendee' }
const REMOVED = { id: 'gone1', role: 'attendee' }
const STRANGER = { id: 'other', role: 'organizer' }
const PLATFORM_ADMIN = { id: 'tikem-admin', role: 'admin' }

function request(id: string, data: Record<string, any>) {
  fake.store.set(`tickets/${id}`, { attendee_name: `Buyer ${id}`, attendee_email: `${id}@x.test`, price_paid: 25, ...data })
}

beforeEach(() => {
  fake.store.clear()
  requestHeaders = {}
  fake.store.set('events/ev1', { title: 'Kompa Night', organizer_id: 'owner1', currency: 'CAD' })
  fake.store.set('events/ev2', { title: 'Brunch', organizer_id: 'owner1', currency: 'USD' })
  fake.store.set('events/evX', { title: 'Someone else', organizer_id: 'other', currency: 'CAD' })
  fake.store.set('organizers/owner1/team/adm1', { uid: 'adm1', role: 'admin', status: 'active' })
  fake.store.set('organizers/owner1/team/mgr1', { uid: 'mgr1', role: 'manager', status: 'active' })
  fake.store.set('organizers/owner1/team/staff1', { uid: 'staff1', role: 'staff', status: 'active' })
  fake.store.set('organizers/owner1/team/gone1', { uid: 'gone1', role: 'manager', status: 'removed' })
  fake.store.set('users/adm1/org_memberships/owner1', { org_id: 'owner1', role: 'admin' })
  fake.store.set('users/mgr1/org_memberships/owner1', { org_id: 'owner1', role: 'manager' })

  request('t1', { event_id: 'ev1', refund_status: 'requested', refund_reason: 'Sick', refund_requested_at: '2026-11-20T10:00:00.000Z', refund_requested_by: 'u1' })
  request('t2', { event_id: 'ev1', refund_status: 'denied', refund_requested_at: '2026-11-19T10:00:00.000Z', refund_requested_by: 'u2' })
  request('t3', { event_id: 'ev2', refund_status: 'manual_required', refund_amount: 20, refund_currency: 'usd', refund_requested_at: '2026-11-21T10:00:00.000Z', refund_requested_via: 'app' })
  request('t4', { event_id: 'ev2', refund_status: 'admin_review', refund_requested_at: '2026-11-18T10:00:00.000Z', refund_reason_category: 'cant_attend' })
  request('t5', { event_id: 'ev2', refund_status: 'requested', refund_requested_at: '2026-11-22T10:00:00.000Z', refund_requested_by: 'u5' })
  // The organizer refunded on their own: not a request.
  request('t6', { event_id: 'ev1', refund_status: 'approved', refund_reason: 'organizer_refund' })
  // Not a refund at all, and another org's request.
  request('t7', { event_id: 'ev1', status: 'valid' })
  request('t8', { event_id: 'evX', refund_status: 'requested', refund_requested_by: 'u8' })
})

async function call(user: any, query = '') {
  currentUser = user
  const res = await GET(new Request(`http://localhost/api/organizer/refunds${query}`))
  return { status: res.status, body: await res.json() }
}

describe('organizer refunds route access', () => {
  it('refuses signed-out callers with 401', async () => {
    expect((await call(null)).status).toBe(401)
    expect((await call(null, '?orgId=owner1')).status).toBe(401)
    expect((await call(null, '?eventId=ev1')).status).toBe(401)
  })

  it('refuses strangers, door staff and removed members with 403', async () => {
    for (const user of [STRANGER, STAFF, REMOVED]) {
      expect((await call(user, '?orgId=owner1')).status).toBe(403)
      expect((await call(user, '?eventId=ev1')).status).toBe(403)
    }
  })

  it('lists only their own org to an organizer acting for themselves', async () => {
    const r = await call(STRANGER)
    expect(r.status).toBe(200)
    expect(r.body.refunds.map((x: any) => x.id)).toEqual(['t8'])
  })

  it('ignores an org header the caller has no seat in', async () => {
    requestHeaders = { 'x-tikem-org': 'owner1' }
    const r = await call(STRANGER)
    expect(r.body.refunds.map((x: any) => x.id)).toEqual(['t8'])
  })

  it('serves the owner, an org admin, a manager and a platform admin', async () => {
    const owner = await call(OWNER)
    expect(owner.status).toBe(200)
    expect(owner.body.refunds.map((x: any) => x.id).sort()).toEqual(['t1', 't2', 't3', 't4', 't5'])

    for (const user of [ADMIN_MEMBER, MANAGER, PLATFORM_ADMIN]) {
      const r = await call(user, '?orgId=owner1')
      expect(r.status).toBe(200)
      expect(r.body.counts).toEqual({ pending: 2, processed: 3, all: 5 })
    }
  })

  it('lists the acting org from the app header for a team member', async () => {
    requestHeaders = { 'x-tikem-org': 'owner1' }
    const r = await call(MANAGER, '?status=pending')
    expect(r.status).toBe(200)
    expect(r.body.refunds.map((x: any) => x.id)).toEqual(['t5', 't1'])
  })

  it('narrows to one event behind the per-event gate', async () => {
    const r = await call(MANAGER, '?eventId=ev1&status=all')
    expect(r.status).toBe(200)
    expect(r.body.refunds.map((x: any) => x.id)).toEqual(['t1', 't2'])
    expect((await call(OWNER, '?eventId=nope')).status).toBe(404)
  })
})

describe('organizer refunds paging shape', () => {
  it('returns rows, nextCursor and counts, newest first, each row once', async () => {
    const seen: string[] = []
    let cursor: string | null = null
    let pages = 0
    do {
      const q: string = `?status=all&limit=2${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`
      const r = await call(OWNER, q)
      expect(r.status).toBe(200)
      expect(Object.keys(r.body).sort()).toEqual(['counts', 'nextCursor', 'refunds'])
      expect(r.body.refunds.length).toBeLessThanOrEqual(2)
      seen.push(...r.body.refunds.map((x: any) => x.id))
      cursor = r.body.nextCursor
      pages++
    } while (cursor && pages < 10)
    expect(pages).toBe(3)
    expect(seen).toEqual(['t5', 't3', 't1', 't2', 't4'])
  })

  it('maps each row to the organizer-facing shape', async () => {
    const r = await call(OWNER, '?status=processed')
    const byId = Object.fromEntries(r.body.refunds.map((x: any) => [x.id, x]))
    expect(Object.keys(byId).sort()).toEqual(['t2', 't3', 't4'])
    expect(byId.t3).toMatchObject({
      ticket_id: 't3',
      status: 'approved',
      event_id: 'ev2',
      event_title: 'Brunch',
      attendee_name: 'Buyer t3',
      attendee_email: 't3@x.test',
      amount: 25,
      currency: 'USD',
      refunded_amount: 20,
      refunded_currency: 'USD',
      created_at: '2026-11-21T10:00:00.000Z',
    })
    expect(byId.t4.status).toBe('under_review')
    expect(byId.t2.status).toBe('denied')
  })

  it('clamps the limit and ignores a junk cursor', async () => {
    const r = await call(OWNER, '?status=all&limit=999&cursor=%%%')
    expect(r.status).toBe(200)
    expect(r.body.refunds).toHaveLength(5)
    expect(r.body.nextCursor).toBeNull()
  })
})

describe('refund request helpers', () => {
  it('maps stored statuses', () => {
    expect(mapStoredStatus('requested')).toBe('pending')
    expect(mapStoredStatus('admin_review')).toBe('under_review')
    expect(mapStoredStatus('processing')).toBe('under_review')
    expect(mapStoredStatus('manual_required')).toBe('approved')
    expect(mapStoredStatus('failed')).toBeNull()
  })

  it('round-trips the cursor and pages ties by id', () => {
    const c = encodeCursor({ created_at: '2026-01-01T00:00:00.000Z', id: 'a' })
    expect(decodeCursor(c)).toEqual({ created_at: '2026-01-01T00:00:00.000Z', id: 'a' })
    expect(decodeCursor('nope')).toBeNull()
    const rows = ['c', 'a', 'b'].map((id) => ({ id, created_at: '2026-01-01T00:00:00.000Z', status: 'pending' as const }))
    const p1 = paginate(rows, { filter: 'all', limit: 2 })
    expect(p1.page.map((r) => r.id)).toEqual(['a', 'b'])
    const p2 = paginate(rows, { filter: 'all', limit: 2, cursor: p1.nextCursor })
    expect(p2.page.map((r) => r.id)).toEqual(['c'])
    expect(p2.nextCursor).toBeNull()
  })
})
