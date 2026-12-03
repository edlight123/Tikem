/**
 * @jest-environment node
 *
 * Ported from Tikra (7607d6a1). Tikra TestFlight 2026-11-27: the App Store
 * reviewer's demo organization showed under Organizations in search. Accounts flagged
 * hidden_from_search are in no search or suggestion; the admin route flags
 * them, dry run first, and never deletes them.
 */
const db: Record<string, Record<string, any>> = {}
let admin = true
const authUsers: Record<string, string> = { 'reviewer@example.org': 'rev-org' }

jest.mock('server-only', () => ({}))
jest.mock('@/lib/auth', () => ({
  requireAdmin: jest.fn(async () => ({ user: admin ? { id: 'admin1' } : null })),
  getCurrentUser: jest.fn(async () => ({ id: 'viewer' })),
}))
jest.mock('@/lib/rate-limit', () => ({ consumeRateLimit: jest.fn(async () => ({ limited: false })) }))
jest.mock('@/lib/firestore/connections', () => ({
  mapConnectionsForViewer: jest.fn(async () => new Map()),
  friendshipStateFrom: jest.fn(() => 'none'),
}))
jest.mock('@/lib/firebase/admin', () => {
  const ref = (col: string, id: string) => ({
    id,
    get: async () => ({ id, ref: ref(col, id), exists: !!db[col]?.[id], data: () => db[col]?.[id] }),
    set: async (d: any, o?: any) => {
      ;(db[col] ||= {})[id] = o?.merge ? { ...(db[col][id] || {}), ...d } : d
    },
    update: async (d: any) => {
      db[col][id] = { ...db[col][id], ...d }
    },
  })
  const q = (col: string, pred: (d: any) => boolean, field?: string, lo?: string, hi?: string): any => ({
    where: (f: string, _op: string, v: any) => q(col, (d) => pred(d) && d[f] === v, field, lo, hi),
    orderBy: (f: string) => q(col, pred, f, lo, hi),
    startAt: (v: string) => q(col, pred, field, v, hi),
    endAt: (v: string) => q(col, pred, field, lo, v),
    select: () => q(col, pred, field, lo, hi),
    limit: () => q(col, pred, field, lo, hi),
    get: async () => ({
      docs: Object.entries(db[col] || {})
        .filter(([, d]) => pred(d) && (!field || (typeof d[field] === 'string' && d[field] >= lo! && d[field] <= hi!)))
        .map(([id, d]) => ({ id, ref: ref(col, id), data: () => d })),
    }),
  })
  return {
    adminAuth: {
      getUserByEmail: async (email: string) => {
        if (!authUsers[email]) throw new Error('not found')
        return { uid: authUsers[email] }
      },
    },
    adminDb: {
      collection: (col: string) => ({
        doc: (id: string) => ref(col, id),
        where: (f: string, op: string, v: any) => q(col, () => true).where(f, op, v),
        orderBy: (f: string) => q(col, () => true, f),
        select: () => q(col, () => true),
      }),
      batch: () => {
        const ops: Array<() => Promise<void>> = []
        return {
          update: (r: any, d: any) => ops.push(() => r.update(d)),
          commit: async () => {
            for (const op of ops) await op()
          },
        }
      },
    },
  }
})

import { GET as searchUsers } from '@/app/api/users/search/route'
import { POST as hideFromSearch } from '@/app/api/admin/users/hide-from-search/route'
import { clearHiddenFromSearchCache, isHiddenFromSearch, looksLikeTestAccount } from '@/lib/search/hidden-accounts'

const post = (body: any) => hideFromSearch(new Request('http://x', { method: 'POST', body: JSON.stringify(body) }) as any)
const search = async (q: string) => (await searchUsers(new Request(`http://x/api/users/search?q=${encodeURIComponent(q)}`))).json()

beforeEach(() => {
  for (const k of Object.keys(db)) delete db[k]
  admin = true
  clearHiddenFromSearchCache()
  db.users = {
    'rev-org': { organization_name: 'Tikem Review Community', full_name: 'Tikem Reviewer' },
    amina: { full_name: 'Tikem Fan Amina' },
  }
  db.public_profiles = {
    'rev-org': { organization_name: 'Tikem Review Community', full_name: 'Tikem Reviewer' },
  }
  db.events = {
    showcase: { organizer_id: 'rev-org', is_published: true, title: 'Eid Bazaar' },
  }
})

describe('search leaves hidden accounts out', () => {
  it('before the flag, the review account shows under People (the bug)', async () => {
    const j = await search('Tikem')
    expect(j.results.map((r: any) => r.uid)).toContain('rev-org')
  })

  it('flagged on users: not offered', async () => {
    db.users['rev-org'].hidden_from_search = true
    const j = await search('Tikem')
    expect(j.results.map((r: any) => r.uid)).not.toContain('rev-org')
    expect(j.results.map((r: any) => r.uid)).toContain('amina')
  })

  it('helpers', () => {
    expect(isHiddenFromSearch({ hidden_from_search: true })).toBe(true)
    expect(isHiddenFromSearch({ hidden_from_search: 'yes' })).toBe(false)
    expect(looksLikeTestAccount('Tikem Review Community')).toBe(true)
    expect(looksLikeTestAccount('App Review Organizer')).toBe(true)
    expect(looksLikeTestAccount('Demo Org')).toBe(true)
    // A real circle with "review" in its name is not suggested.
    expect(looksLikeTestAccount('Quran Review Circle')).toBe(false)
    expect(looksLikeTestAccount('Masjid Al-Iman')).toBe(false)
  })
})

describe('POST /api/admin/users/hide-from-search', () => {
  it('is admin only', async () => {
    admin = false
    expect((await post({ emails: ['reviewer@example.org'] })).status).toBe(401)
  })

  it('dry run: lists the account and name suggestions, writes nothing', async () => {
    const j = await (await post({ emails: ['reviewer@example.org', 'nobody@example.org'], unlistEvents: true })).json()
    expect(j.dryRun).toBe(true)
    expect(j.targets).toEqual([{ uid: 'rev-org', name: 'Tikem Review Community', email: 'reviewer@example.org', hiddenNow: false, events: 1 }])
    expect(j.suggestions.map((s: any) => s.uid)).toEqual(['rev-org'])
    expect(j.notFound).toEqual(['nobody@example.org'])
    expect(db.users['rev-org'].hidden_from_search).toBeUndefined()
    expect(db.events.showcase.show_on_explore).toBeUndefined()
  })

  it('apply flags users and the projection, keeps the account, and search drops it', async () => {
    await post({ emails: ['reviewer@example.org'], apply: true })
    expect(db.users['rev-org']).toMatchObject({ hidden_from_search: true, organization_name: 'Tikem Review Community' })
    expect(db.public_profiles['rev-org'].hidden_from_search).toBe(true)
    // Events untouched unless asked.
    expect(db.events.showcase.show_on_explore).toBeUndefined()
    const j = await search('Tikem')
    expect(j.results.map((r: any) => r.uid)).not.toContain('rev-org')
  })

  it('unlistEvents makes their events link-only; hidden:false restores exactly those', async () => {
    await post({ uids: ['rev-org'], unlistEvents: true, apply: true })
    expect(db.events.showcase).toMatchObject({ show_on_explore: false, unlisted_by_search_hide: true })
    await post({ uids: ['rev-org'], unlistEvents: true, hidden: false, apply: true })
    expect(db.events.showcase).toMatchObject({ show_on_explore: true, unlisted_by_search_hide: false })
    expect(db.users['rev-org'].hidden_from_search).toBe(false)
  })
})
