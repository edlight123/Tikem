/**
 * @jest-environment node
 *
 * Ported from Tikra (df499750): searching an organization's name on the
 * website found nothing, since search covered events only. Organizer accounts
 * are searchable now, hidden and review accounts left out, and a named
 * organizer's upcoming events join the event results.
 */
const db: Record<string, Record<string, any>> = {}

jest.mock('server-only', () => ({}))
jest.mock('next/cache', () => ({ unstable_cache: (fn: any) => fn, revalidateTag: jest.fn() }))
jest.mock('@/lib/rate-limit', () => ({
  consumeRateLimit: jest.fn(async () => ({ limited: false })),
  clientIpKey: () => '1.1.1.1',
}))
jest.mock('@/lib/firebase/admin', () => {
  const docsOf = (col: string, pred: (d: any) => boolean) =>
    Object.entries(db[col] || {})
      .filter(([, d]) => pred(d))
      .map(([id, d]) => ({ id, exists: true, data: () => d }))
  const q = (col: string, pred: (d: any) => boolean): any => ({
    where: (f: string, op: string, v: any) =>
      q(col, (d) => {
        if (!pred(d)) return false
        if (op === '==') return d[f] === v
        return true
      }),
    orderBy: () => q(col, pred),
    select: () => q(col, pred),
    limit: () => q(col, pred),
    get: async () => ({ docs: docsOf(col, pred) }),
  })
  return {
    adminDb: {
      collection: (col: string) => ({
        doc: (id: string) => ({ __col: col, id }),
        where: (f: string, op: string, v: any) => q(col, () => true).where(f, op, v),
      }),
      getAll: async (...refs: any[]) =>
        refs
          .filter((r) => r && r.__col)
          .map((r) => ({ id: r.id, exists: !!db[r.__col]?.[r.id], data: () => db[r.__col]?.[r.id] })),
    },
  }
})

import { accountExcluded, accountRow, matchOrganizer, mergeEventDocs, organizationRow, organizersToMerge } from '@/lib/search/organizers'
import { buildOrganizerIndex, searchOrganizers } from '@/lib/search/organizers-server'
import { clearHiddenFromSearchCache } from '@/lib/search/hidden-accounts'

const NOW = Date.parse('2026-12-01T12:00:00Z')
const day = (n: number) => new Date(NOW + n * 86_400_000).toISOString()
const ev = (organizer_id: string, n: number, extra: Record<string, any> = {}) => ({
  organizer_id,
  is_published: true,
  title: `Event ${n}`,
  start_datetime: day(n),
  end_datetime: day(n),
  ...extra,
})

function seed() {
  for (const k of Object.keys(db)) delete db[k]
  db.users = {
    kompa: { role: 'organizer', full_name: 'Jean Kompa', organization_name: 'Kompa Nights' },
    'rev-org': { role: 'organizer', full_name: 'Review Person', organization_name: 'Kompa Review Community', hidden_from_search: true },
    banned1: { role: 'organizer', organization_name: 'Kompa Banned Club', status: 'banned' },
    deact: { role: 'organizer', organization_name: 'Kompa Sleeping Org', account_status: 'deactivated' },
    montreal: { role: 'organizer', organization_name: 'Centre Communautaire Montréal', is_verified: true },
    priv: { role: 'organizer', full_name: 'Private Kompa Person', privacy: { profile_visibility: 'private' } },
    pers: { role: 'organizer', full_name: 'Amina Kompawi', username: 'aminak' },
    attendee: { role: 'attendee', full_name: 'Kompa Fan' },
  }
  db.public_profiles = {
    kompa: { organization_name: 'Kompa Nights', organization_logo: 'https://tikem.co/brand/kompa.png' },
    montreal: { organization_name: 'Centre Communautaire Montréal', is_verified: true },
  }
  db.events = {
    k1: ev('kompa', 1),
    k2: ev('kompa', 2),
    kUnlisted: ev('kompa', 3, { show_on_explore: false }),
    kPast: ev('kompa', -3),
    kDraft: ev('kompa', 4, { is_published: false }),
    m1: ev('montreal', 5),
  }
  clearHiddenFromSearchCache()
}

describe('organizer matching (pure)', () => {
  const row = { id: 'x', name: 'Kompa Nights', alt: ['kompanights'], logo: null, kind: 'org' as const, verified: false }
  it('ranks the whole name, then its start, then word prefixes', () => {
    expect(matchOrganizer(row, 'kompa nights')).toBe(0)
    expect(matchOrganizer(row, 'KOMPA NIGHTS')).toBe(0)
    expect(matchOrganizer(row, 'kompanights')).toBe(0)
    expect(matchOrganizer(row, 'Kompa')).toBe(1)
    expect(matchOrganizer(row, 'nig')).toBe(2)
    expect(matchOrganizer(row, 'nights kom')).toBe(2)
    expect(matchOrganizer(row, 'rara')).toBe(-1)
  })
  it('folds accents both ways', () => {
    const r = { ...row, name: 'Centre Communautaire Montréal', alt: [] }
    expect(matchOrganizer(r, 'montreal')).toBe(2)
    expect(matchOrganizer(r, 'MONTRÉAL')).toBe(2)
  })
  it('leaves out hidden, banned, suspended, deactivated and deleted accounts', () => {
    expect(accountExcluded({ hidden_from_search: true })).toBe(true)
    expect(accountExcluded({ status: 'banned' })).toBe(true)
    expect(accountExcluded({ status: 'suspended' })).toBe(true)
    expect(accountExcluded({ account_status: 'deactivated' })).toBe(true)
    expect(accountExcluded({ account_deleted: true })).toBe(true)
    expect(accountExcluded({ status: 'active' })).toBe(false)
    expect(accountRow('a', { organization_name: 'X' }, { hidden_from_search: true })).toBeNull()
    expect(organizationRow('org_a', { kind: 'organization', organization_name: 'X' }, null, { status: 'banned' })).toBeNull()
  })
  it('merges events once each, by start', () => {
    const merged = mergeEventDocs(
      [{ id: 'b', start_datetime: day(2) }, { id: 'a', start_datetime: day(1) }],
      [{ id: 'a', start_datetime: day(1) }, { id: 'c', start_datetime: day(0) }]
    )
    expect(merged.map((e) => e.id)).toEqual(['c', 'a', 'b'])
  })
  it('merges the strong matches with events only', () => {
    const hit = (id: string, n: number) => ({ id, name: id, avatar: null, kind: 'org' as const, upcoming_count: n, verified: false, href: '' })
    expect(organizersToMerge([{ hit: hit('a', 3), rank: 0 }, { hit: hit('b', 0), rank: 1 }, { hit: hit('c', 5), rank: 2 }])).toEqual(['a'])
    expect(organizersToMerge([{ hit: hit('c', 5), rank: 2 }])).toEqual(['c'])
    expect(organizersToMerge([{ hit: hit('c', 5), rank: 2 }, { hit: hit('d', 1), rank: 2 }])).toEqual([])
  })
})

describe('searchOrganizers', () => {
  beforeEach(seed)

  it('"kompa nights" finds the account first, with its profile link and upcoming count', async () => {
    const r = await searchOrganizers('kompa nights', { now: NOW })
    expect(r.organizers[0]).toEqual({
      id: 'kompa',
      name: 'Kompa Nights',
      avatar: 'https://tikem.co/brand/kompa.png',
      kind: 'org',
      // Unlisted, past and draft events are not counted.
      upcoming_count: 2,
      verified: false,
      href: '/profile/organizer/kompa',
    })
    expect(r.merge).toEqual(['kompa'])
    // The review account's "Kompa Review Community" matches, and stays out.
    expect(r.organizers.map((h) => h.id)).not.toContain('rev-org')
  })

  it('"Kompa" leaves out hidden, banned, deactivated, private-person and attendee accounts', async () => {
    const ids = (await searchOrganizers('Kompa', { now: NOW, limit: 20 })).organizers.map((h) => h.id)
    expect(ids[0]).toBe('kompa')
    for (const out of ['rev-org', 'banned1', 'deact', 'priv', 'attendee']) expect(ids).not.toContain(out)
  })

  it('an accented name and a handle find the right organizer', async () => {
    const m = (await searchOrganizers('montreal', { now: NOW })).organizers
    expect(m.map((h) => h.id)).toEqual(['montreal'])
    expect(m[0].verified).toBe(true)
    const h = (await searchOrganizers('aminak', { now: NOW })).organizers
    expect(h.map((x) => [x.id, x.kind])).toEqual([['pers', 'person']])
  })

  it('the trusted flag list hides an account whose own docs lack the flag', async () => {
    db.users.flagged = { role: 'organizer', organization_name: 'Montreal Test Org' }
    db.users.flagged2 = { role: 'organizer', organization_name: 'Other', hidden_from_search: true }
    const rows = await buildOrganizerIndex()
    expect(rows.map((r) => r.id)).toContain('flagged')
    expect(rows.map((r) => r.id)).not.toContain('flagged2')
  })

  it('blocked organizers can be left out', async () => {
    const ids = (await searchOrganizers('kompa', { now: NOW, exclude: new Set(['kompa']) })).organizers.map((h) => h.id)
    expect(ids).not.toContain('kompa')
  })
})

describe('GET /api/search/organizers', () => {
  beforeEach(seed)

  it('answers organizers and whose events to merge', async () => {
    const { GET } = await import('@/app/api/search/organizers/route')
    const body = await (await GET(new Request('http://x/api/search/organizers?q=kompa%20nights'))).json()
    expect(Object.keys(body).sort()).toEqual(['merge', 'organizers'])
    expect(body.organizers[0]).toMatchObject({ id: 'kompa', kind: 'org', href: '/profile/organizer/kompa' })
  })

  it('a one-letter query answers nothing without reading', async () => {
    const { GET } = await import('@/app/api/search/organizers/route')
    const body = await (await GET(new Request('http://x/api/search/organizers?q=k'))).json()
    expect(body).toEqual({ organizers: [], merge: [] })
  })
})
