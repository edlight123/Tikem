/** @jest-environment node */
import {
  eventViewTimezone,
  isBotViewRequest,
  isViewableEvent,
  normalizeDeviceId,
  recordEventView,
  viewDayKey,
  viewDedupeId,
  viewerKey,
  VIEW_SEEN_TTL_MS,
  type RecordViewDeps,
} from '@/lib/events/views'

const DEVICE = 'a1b2c3d4e5f6a7b8c9d0e1f2'
const published = { is_published: true, organizer_id: 'org1', timezone: 'America/Port-au-Prince' }

function makeDeps(event: Record<string, any> | null = published, opts: { team?: string[] } = {}) {
  const seen = new Set<string>()
  const increments: Array<{ eventId: string; day: string }> = []
  const all: Array<{ eventId: string; day: string; unique: boolean; source: string; organizerId: string }> = []
  const claims: Array<{ id: string; expiresAt: Date }> = []
  const deps: RecordViewDeps = {
    loadEvent: jest.fn(async () => event),
    isTeamMember: jest.fn(async (_org: string, uid: string) => (opts.team || []).includes(uid)),
    claimDedupe: jest.fn(async (id: string, expiresAt: Date) => {
      claims.push({ id, expiresAt })
      if (seen.has(id)) return false
      seen.add(id)
      return true
    }),
    increment: jest.fn(async (eventId: string, day: string, inc) => {
      all.push({ eventId, day, ...inc })
      // `increments` keeps the unique (first-of-day) counts the older tests check.
      if (inc.unique) increments.push({ eventId, day })
    }),
    now: () => new Date('2026-11-22T15:00:00Z'),
  }
  return { deps, increments, claims, all }
}

describe('viewer key', () => {
  it('prefers the uid, then the app device id, then the web cookie', () => {
    expect(viewerKey({ uid: 'u1', deviceId: DEVICE, cookieId: DEVICE })).toBe('u:u1')
    expect(viewerKey({ deviceId: DEVICE, cookieId: 'b'.repeat(32) })).toBe(`d:${DEVICE}`)
    expect(viewerKey({ cookieId: 'b'.repeat(32) })).toBe(`c:${'b'.repeat(32)}`)
    expect(viewerKey({})).toBeNull()
  })

  it('rejects junk device ids', () => {
    expect(normalizeDeviceId('short')).toBeNull()
    expect(normalizeDeviceId('has spaces in it here ok')).toBeNull()
    expect(normalizeDeviceId('x'.repeat(65))).toBeNull()
    expect(normalizeDeviceId(42)).toBeNull()
    expect(normalizeDeviceId(DEVICE)).toBe(DEVICE)
  })
})

describe('dedupe id', () => {
  it('is a stable hash that never contains the viewer id', () => {
    const id = viewDedupeId('ev1', 'u:alice', '2026-11-22')
    expect(id).toMatch(/^[0-9a-f]{40}$/)
    expect(id).toBe(viewDedupeId('ev1', 'u:alice', '2026-11-22'))
    expect(id).not.toContain('alice')
  })

  it('differs per event, per viewer and per day', () => {
    const base = viewDedupeId('ev1', 'u:alice', '2026-11-22')
    expect(viewDedupeId('ev2', 'u:alice', '2026-11-22')).not.toBe(base)
    expect(viewDedupeId('ev1', 'u:bob', '2026-11-22')).not.toBe(base)
    expect(viewDedupeId('ev1', 'u:alice', '2026-11-23')).not.toBe(base)
  })
})

describe('day key and timezone', () => {
  it('uses the event timezone for the day boundary', () => {
    const lateEvening = new Date('2026-11-23T02:00:00Z') // 21:00 on the 22nd in Port-au-Prince
    expect(viewDayKey(lateEvening, 'America/Port-au-Prince')).toBe('2026-11-22')
    expect(viewDayKey(lateEvening, 'UTC')).toBe('2026-11-23')
  })

  it('falls back to the market timezone, then Eastern, on missing or bad zones', () => {
    expect(eventViewTimezone({ timezone: 'Europe/Paris' })).toBe('Europe/Paris')
    expect(eventViewTimezone({ timezone: 'Not/AZone', country: 'HT' }, (c) => (c === 'HT' ? 'America/Port-au-Prince' : null))).toBe(
      'America/Port-au-Prince',
    )
    expect(eventViewTimezone({})).toBe('America/New_York')
  })
})

describe('viewable events', () => {
  it('counts published events only', () => {
    expect(isViewableEvent({ is_published: true })).toBe(true)
    expect(isViewableEvent({ status: 'published' })).toBe(true)
    expect(isViewableEvent({ is_published: false, status: 'draft' })).toBe(false)
    expect(isViewableEvent({ is_published: true, rejected: true })).toBe(false)
    expect(isViewableEvent({ is_published: true, hidden_pending_review: true })).toBe(false)
    expect(isViewableEvent(null)).toBe(false)
  })
})

describe('recordEventView', () => {
  it('counts a first view and dedupes the same viewer the same day', async () => {
    const { deps, increments, claims } = makeDeps()
    expect(await recordEventView({ eventId: 'ev1', deviceId: DEVICE }, deps)).toBe('counted')
    expect(await recordEventView({ eventId: 'ev1', deviceId: DEVICE }, deps)).toBe('deduped')
    expect(increments).toEqual([{ eventId: 'ev1', day: '2026-11-22' }])
    // claims[0] is the 30-minute repeat marker, claims[1] the daily one.
    expect(claims[1].expiresAt.getTime() - new Date('2026-11-22T15:00:00Z').getTime()).toBe(VIEW_SEEN_TTL_MS)
  })

  it('counts different viewers separately', async () => {
    const { deps, increments } = makeDeps()
    await recordEventView({ eventId: 'ev1', deviceId: DEVICE }, deps)
    await recordEventView({ eventId: 'ev1', uid: 'fan1' }, deps)
    await recordEventView({ eventId: 'ev1', cookieId: 'c'.repeat(32) }, deps)
    expect(increments).toHaveLength(3)
  })

  it('counts the same viewer again on a new day', async () => {
    const { deps, increments } = makeDeps()
    await recordEventView({ eventId: 'ev1', uid: 'fan1' }, deps)
    deps.now = () => new Date('2026-11-23T15:00:00Z')
    expect(await recordEventView({ eventId: 'ev1', uid: 'fan1' }, deps)).toBe('counted')
    expect(increments.map((i) => i.day)).toEqual(['2026-11-22', '2026-11-23'])
  })

  it("never counts the organizer's or their team's own views", async () => {
    const { deps, increments } = makeDeps(published, { team: ['staff1'] })
    expect(await recordEventView({ eventId: 'ev1', uid: 'org1' }, deps)).toBe('own')
    expect(await recordEventView({ eventId: 'ev1', uid: 'staff1', deviceId: DEVICE }, deps)).toBe('own')
    expect(increments).toHaveLength(0)
    expect(deps.claimDedupe).not.toHaveBeenCalled()
  })

  it('ignores drafts, missing events, bad ids and anonymous callers with no id', async () => {
    expect(await recordEventView({ eventId: 'ev1', deviceId: DEVICE }, makeDeps({ is_published: false }).deps)).toBe('not_public')
    expect(await recordEventView({ eventId: 'ev1', deviceId: DEVICE }, makeDeps(null).deps)).toBe('not_public')
    const { deps } = makeDeps()
    expect(await recordEventView({ eventId: '../etc', deviceId: DEVICE }, deps)).toBe('invalid')
    expect(await recordEventView({ eventId: 'ev1' }, deps)).toBe('no_viewer')
    expect(deps.loadEvent).not.toHaveBeenCalled()
  })
})

describe('repeat views and sources', () => {
  it('counts a repeat open (after 30 minutes) as a view but not a unique viewer', async () => {
    const { deps, all } = makeDeps()
    await recordEventView({ eventId: 'ev1', deviceId: DEVICE, source: 'share' }, deps)
    deps.now = () => new Date('2026-11-22T15:31:00Z')
    await recordEventView({ eventId: 'ev1', deviceId: DEVICE, source: 'search' }, deps)
    expect(all).toEqual([
      { eventId: 'ev1', day: '2026-11-22', unique: true, source: 'share', organizerId: 'org1' },
      { eventId: 'ev1', day: '2026-11-22', unique: false, source: 'search', organizerId: 'org1' },
    ])
  })

  it('reloading within 30 minutes never inflates total views', async () => {
    const { deps, all, claims } = makeDeps()
    expect(await recordEventView({ eventId: 'ev1', deviceId: DEVICE }, deps)).toBe('counted')
    for (let i = 0; i < 20; i++) {
      deps.now = () => new Date(Date.parse('2026-11-22T15:00:00Z') + i * 60_000)
      expect(await recordEventView({ eventId: 'ev1', deviceId: DEVICE }, deps)).toBe('deduped')
    }
    expect(all).toHaveLength(1)
    // The repeat marker lives only until just after its 30-minute bucket ends.
    expect(claims[0].expiresAt.getTime()).toBe(Date.parse('2026-11-22T15:31:00Z'))
    // Another event, or another viewer, is its own count.
    await recordEventView({ eventId: 'ev2', deviceId: DEVICE }, deps)
    await recordEventView({ eventId: 'ev1', uid: 'fan1' }, deps)
    expect(all).toHaveLength(3)
  })

  it('defaults the source to direct', async () => {
    const { deps, all } = makeDeps()
    await recordEventView({ eventId: 'ev1', uid: 'fan1' }, deps)
    expect(all[0].source).toBe('direct')
  })

  it('never writes anything for the organizer or a draft', async () => {
    const own = makeDeps(published, { team: ['staff1'] })
    await recordEventView({ eventId: 'ev1', uid: 'staff1', source: 'tikem' }, own.deps)
    expect(own.deps.increment).not.toHaveBeenCalled()
    const draft = makeDeps({ is_published: false, organizer_id: 'org1' })
    await recordEventView({ eventId: 'ev1', deviceId: DEVICE }, draft.deps)
    expect(draft.deps.increment).not.toHaveBeenCalled()
  })
})

describe('bot filter', () => {
  const headers = (h: Record<string, string>) => ({ get: (n: string) => h[n.toLowerCase()] ?? null })
  const SAFARI = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'

  it('lets a normal browser and the app through', () => {
    expect(isBotViewRequest(headers({ 'user-agent': SAFARI }))).toBe(false)
    expect(isBotViewRequest(headers({ 'user-agent': 'Tikem/1.0.4 CFNetwork/1568 Darwin/24.0.0' }))).toBe(false)
  })

  it('drops crawlers, link previews, scripts and an empty user agent', () => {
    for (const ua of [
      'Googlebot/2.1 (+http://www.google.com/bot.html)',
      'facebookexternalhit/1.1',
      'WhatsApp/2.23.20.0',
      'Mozilla/5.0 (X11; Linux x86_64) HeadlessChrome/120.0',
      'curl/8.4.0',
      'python-requests/2.31',
      '',
    ]) {
      expect(isBotViewRequest(headers({ 'user-agent': ua }))).toBe(true)
    }
  })

  it('drops requests the edge flagged as bots, and prefetches', () => {
    expect(isBotViewRequest(headers({ 'user-agent': SAFARI, 'x-vercel-bot': '1' }))).toBe(true)
    expect(isBotViewRequest(headers({ 'user-agent': SAFARI, 'x-vercel-verified-bot': 'googlebot' }))).toBe(true)
    expect(isBotViewRequest(headers({ 'user-agent': SAFARI, 'x-vercel-bot': 'false' }))).toBe(false)
    expect(isBotViewRequest(headers({ 'user-agent': SAFARI, 'sec-purpose': 'prefetch;prerender' }))).toBe(true)
    expect(isBotViewRequest(headers({ 'user-agent': SAFARI, purpose: 'prefetch' }))).toBe(true)
  })
})
