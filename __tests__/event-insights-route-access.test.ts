/**
 * GET /api/organizer/events/[id]/insights: page-view stats are for the event's
 * organizer, their team, or a platform admin. Nobody else, signed in or not.
 *
 * @jest-environment node
 */
const store = new Map<string, any>()

function docRef(path: string): any {
  return {
    id: path.split('/').pop(),
    path,
    get: async () => ({ exists: store.has(path), id: path.split('/').pop(), data: () => store.get(path) }),
    collection: (name: string) => ({ doc: (id: string) => docRef(`${path}/${name}/${id}`) }),
  }
}

jest.mock('@/lib/firebase/admin', () => ({
  adminDb: { collection: (name: string) => ({ doc: (id: string) => docRef(`${name}/${id}`) }) },
  adminAuth: {},
}))
jest.mock('next/headers', () => ({
  headers: async () => ({ get: () => null }),
  cookies: async () => ({ get: () => undefined }),
}))

let currentUser: any = null
jest.mock('@/lib/auth', () => ({ getCurrentUser: async () => currentUser }))

const loadEventViewInsights = jest.fn(async (_id: string, _event: any) => ({ series: [], totals: { views: 3, unique: 2 } }))
jest.mock('@/lib/events/views-server', () => ({
  loadEventViewInsights: (id: string, event: any) => loadEventViewInsights(id, event),
}))

import { GET } from '@/app/api/organizer/events/[id]/insights/route'

const OWNER = { id: 'owner1', role: 'organizer' }
const MANAGER = { id: 'mgr1', role: 'attendee' }
const STAFF = { id: 'staff1', role: 'attendee' }
const STRANGER = { id: 'other', role: 'organizer' }
const REMOVED = { id: 'gone1', role: 'attendee' }
const PLATFORM_ADMIN = { id: 'adm', role: 'admin' }

beforeEach(() => {
  store.clear()
  loadEventViewInsights.mockClear()
  store.set('events/ev1', { title: 'Kompa Night', organizer_id: 'owner1', is_published: true })
  store.set('organizers/owner1/team/mgr1', { uid: 'mgr1', role: 'manager', status: 'active' })
  store.set('organizers/owner1/team/staff1', { uid: 'staff1', role: 'staff', status: 'active' })
  store.set('organizers/owner1/team/gone1', { uid: 'gone1', role: 'manager', status: 'removed' })
})

async function call(user: any, id = 'ev1') {
  currentUser = user
  const res = await GET(new Request(`http://localhost/api/organizer/events/${id}/insights`), { params: Promise.resolve({ id }) })
  return { status: res.status, body: await res.json() }
}

describe('event insights access', () => {
  it('refuses signed-out callers', async () => {
    expect((await call(null)).status).toBe(401)
    expect(loadEventViewInsights).not.toHaveBeenCalled()
  })

  it('refuses a stranger and a removed team member', async () => {
    expect((await call(STRANGER)).status).toBe(403)
    expect((await call(REMOVED)).status).toBe(403)
    expect(loadEventViewInsights).not.toHaveBeenCalled()
  })

  it('serves the owner, the team and a platform admin', async () => {
    for (const user of [OWNER, MANAGER, PLATFORM_ADMIN]) {
      const r = await call(user)
      expect(r.status).toBe(200)
      expect(r.body.insights.totals).toEqual({ views: 3, unique: 2 })
    }
    expect(loadEventViewInsights).toHaveBeenCalledWith('ev1', expect.objectContaining({ organizer_id: 'owner1' }))
  })

  it('applies the same view permission to door staff as the rest of the event pages', async () => {
    const { orgCan } = jest.requireActual('@/lib/organizer/teamRoles')
    expect((await call(STAFF)).status).toBe(orgCan('staff', 'view') ? 200 : 403)
  })

  it('404s a missing event and junk ids', async () => {
    expect((await call(OWNER, 'nope')).status).toBe(404)
    expect((await call(OWNER, 'a/b')).status).toBe(404)
  })
})
