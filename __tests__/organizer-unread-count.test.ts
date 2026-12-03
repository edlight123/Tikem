/**
 * The organizer Messages tab badge: GET /api/organizer/messages/unread-count
 * counts unread attendee threads for the acting org across every event with two
 * aggregate counts (no thread reads). Unread = no `organizer_read_at`, the
 * same rule the inbox uses; a follow-up DELETES the field so it counts again.
 *
 * @jest-environment node
 */
const store = new Map<string, any>()
let aggregateFails = false
const counted: string[] = []

function docRef(path: string): any {
  return {
    id: path.split('/').pop(),
    path,
    get: async () => ({ exists: store.has(path), id: path.split('/').pop(), data: () => store.get(path) }),
    collection: (name: string) => colRef(`${path}/${name}`),
  }
}

type Filter = [string, string, any]
function colRef(path: string, filters: Filter[] = []): any {
  const rows = () =>
    Array.from(store.entries())
      .filter(([k]) => k.startsWith(`${path}/`) && !k.slice(path.length + 1).includes('/'))
      .filter(([, v]) =>
        filters.every(([f, op, val]) => (op === '!=' ? v?.[f] !== undefined && v?.[f] !== val : v?.[f] === val))
      )
  const q: any = {
    doc: (id: string) => docRef(`${path}/${id}`),
    where: (f: string, op: string, v: any) => colRef(path, [...filters, [f, op, v]]),
    orderBy: () => q,
    limit: () => q,
    select: () => q,
    count: () => ({
      get: async () => {
        if (aggregateFails) throw new Error('FAILED_PRECONDITION: The query requires an index')
        counted.push(filters.map(([f, op, v]) => `${f} ${op} ${String(v)}`).join(' & '))
        return { data: () => ({ count: rows().length }) }
      },
    }),
    get: async () => {
      const docs = rows().map(([k, v]) => ({ id: k.split('/').pop(), data: () => v }))
      return { docs, empty: docs.length === 0, size: docs.length }
    },
  }
  return q
}

jest.mock('@/lib/firebase/admin', () => ({
  adminDb: { collection: (name: string) => colRef(name) },
  adminAuth: {},
}))
let requestHeaders: Record<string, string> = {}
jest.mock('next/headers', () => ({
  headers: async () => ({ get: (name: string) => requestHeaders[name.toLowerCase()] ?? null }),
  cookies: async () => ({ get: () => undefined }),
}))
let currentUser: any = null
jest.mock('@/lib/auth', () => ({ getCurrentUser: async () => currentUser }))

import { GET } from '@/app/api/organizer/messages/unread-count/route'
import { countUnreadForOrganizer } from '@/lib/organizer-messages'

const READ = { _seconds: 1 }

beforeEach(() => {
  store.clear()
  counted.length = 0
  aggregateFails = false
  requestHeaders = {}
  store.set('organizer_messages/m1', { organizer_id: 'owner1', event_id: 'ev1' })
  store.set('organizer_messages/m2', { organizer_id: 'owner1', event_id: 'ev2', organizer_read_at: READ })
  store.set('organizer_messages/m3', { organizer_id: 'owner1', event_id: 'ev2', organizer_read_at: null })
  store.set('organizer_messages/m4', { organizer_id: 'owner1', event_id: 'ev3', organizer_read_at: READ })
  store.set('organizer_messages/m5', { organizer_id: 'owner1', event_id: 'ev3' })
  store.set('organizer_messages/o1', { organizer_id: 'other', event_id: 'evX' })
  store.set('organizers/owner1/team/mgr1', { uid: 'mgr1', role: 'manager', status: 'active' })
  store.set('organizers/owner1/team/staff1', { uid: 'staff1', role: 'staff', status: 'active' })
})

describe('countUnreadForOrganizer', () => {
  it('counts threads with no organizer_read_at (missing or null) across every event', async () => {
    expect(await countUnreadForOrganizer('owner1')).toBe(3)
    expect(counted).toEqual(['organizer_id == owner1', 'organizer_id == owner1 & organizer_read_at != null'])
  })

  it('is 0 for an org with no threads and for an empty id', async () => {
    expect(await countUnreadForOrganizer('nobody')).toBe(0)
    expect(await countUnreadForOrganizer('')).toBe(0)
  })

  it('falls back to counting the newest page when the aggregate index is missing', async () => {
    aggregateFails = true
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {})
    expect(await countUnreadForOrganizer('owner1')).toBe(3)
    warn.mockRestore()
  })
})

describe('GET /api/organizer/messages/unread-count', () => {
  async function call(user: any) {
    currentUser = user
    const res = await GET()
    return { status: res.status, body: await res.json(), cache: res.headers.get('cache-control') }
  }

  it('401 signed out, 403 for door staff with the org selected', async () => {
    expect((await call(null)).status).toBe(401)
    requestHeaders = { 'x-tikem-org': 'owner1' }
    expect((await call({ id: 'staff1', role: 'attendee' })).status).toBe(403)
  })

  it("serves the owner's count with a short private cache", async () => {
    const r = await call({ id: 'owner1', role: 'organizer' })
    expect(r.status).toBe(200)
    expect(r.body).toEqual({ unreadCount: 3 })
    expect(r.cache).toBe('private, max-age=30')
  })

  it('serves a manager the org they act for, never their own', async () => {
    requestHeaders = { 'x-tikem-org': 'owner1' }
    expect((await call({ id: 'mgr1', role: 'attendee' })).body).toEqual({ unreadCount: 3 })
    // An organizer with no seat in owner1 gets their own org's count.
    expect((await call({ id: 'other', role: 'organizer' })).body).toEqual({ unreadCount: 1 })
  })
})
