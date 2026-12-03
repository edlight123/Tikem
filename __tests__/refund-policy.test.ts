/**
 * The organizer refund policy (lib/tickets/refundPolicy.ts) and event-wide
 * capacity (lib/events/capacityTotal.ts): validation, the percentage at every
 * boundary, time zones, the purchase snapshot encoding, the app mirrors, and
 * the firestore.rules guards.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import * as policy from '@/lib/tickets/refundPolicy'
import * as capacity from '@/lib/events/capacityTotal'

const H = 3_600_000
const START = Date.parse('2026-12-12T19:00:00Z') // 11:00 AM PST

const std = (full: number, partial: Array<[number, number]> = []) => ({
  v: 1,
  kind: 'standard',
  full_until_hours: full,
  partial: partial.map(([until_hours, percent]) => ({ until_hours, percent })),
})

describe('validateRefundPolicy', () => {
  it.each([
    ['the default', std(24)],
    ['full until the start', std(0)],
    ['7 days then 50% to 24h', std(168, [[24, 50]])],
    ['two partial windows', std(168, [[48, 50], [24, 25]])],
    ['no refunds', { v: 1, kind: 'none', full_until_hours: 0, partial: [] }],
    ['one year', std(8760)],
  ])('accepts %s', (_l, p) => {
    expect(policy.validateRefundPolicy(p).ok).toBe(true)
  })

  it.each([
    ['null', null, 'shape'],
    ['an array', [], 'shape'],
    ['an unknown key', { ...std(24), extra: 1 }, 'shape'],
    ['v 2', { ...std(24), v: 2 }, 'shape'],
    ['a bad kind', { ...std(24), kind: 'partial' }, 'shape'],
    ['fractional hours', std(24.5), 'hours'],
    ['negative hours', std(-1), 'hours'],
    ['over a year', std(8761), 'hours'],
    ['percent 0', std(168, [[24, 0]]), 'percent'],
    ['percent 100', std(168, [[24, 100]]), 'percent'],
    ['fractional percent', std(168, [[24, 50.5]]), 'percent'],
    ['a window not after the full cutoff', std(24, [[24, 50]]), 'order'],
    ['windows out of order', std(168, [[24, 50], [48, 25]]), 'order'],
    ['a later window paying more', std(168, [[48, 25], [24, 50]]), 'order'],
    ['three windows', std(168, [[72, 75], [48, 50], [24, 25]]), 'too_many'],
    ['"none" with a cutoff', { v: 1, kind: 'none', full_until_hours: 24, partial: [] }, 'shape'],
    ['"none" with windows', { v: 1, kind: 'none', full_until_hours: 0, partial: [{ until_hours: 1, percent: 5 }] }, 'shape'],
    ['a window with an extra key', { ...std(48), partial: [{ until_hours: 24, percent: 50, x: 1 }] }, 'shape'],
  ])('refuses %s', (_l, p, error) => {
    expect(policy.validateRefundPolicy(p)).toEqual({ ok: false, error })
  })

  it('normalizes anything invalid or missing to the default (full until 24h)', () => {
    // Tikèm: no policy means no refunds through Tikèm, never a silent opt-in.
    expect(policy.normalizeRefundPolicy(undefined)).toEqual(policy.DEFAULT_REFUND_POLICY)
    expect(policy.normalizeRefundPolicy({ kind: 'weird' })).toEqual(policy.DEFAULT_REFUND_POLICY)
    expect(policy.DEFAULT_REFUND_POLICY).toEqual({ v: 1, kind: 'none', full_until_hours: 0, partial: [] })
    expect(policy.refundPolicySnapshot(undefined)).toBeNull()
    expect(policy.refundPolicySnapshot({ kind: 'weird' })).toBeNull()
    expect(policy.refundPolicySnapshot(std(24))).toEqual(std(24))
    expect(policy.STANDARD_24H_POLICY).toEqual(std(24))
  })
})

describe('refundPercentAt: boundaries', () => {
  const def = policy.normalizeRefundPolicy(std(24))
  it('exactly 24h before the start is still a full refund (inclusive deadline)', () => {
    expect(policy.refundPercentAt(def, START, START - 24 * H)).toBe(100)
  })
  it('one millisecond later it is nothing', () => {
    expect(policy.refundPercentAt(def, START, START - 24 * H + 1)).toBe(0)
  })
  it('nothing at or after the start, whatever the policy', () => {
    expect(policy.refundPercentAt(policy.normalizeRefundPolicy(std(0)), START, START)).toBe(0)
    expect(policy.refundPercentAt(policy.normalizeRefundPolicy(std(0)), START, START - 1)).toBe(100)
  })
  it('nothing without a start date', () => {
    expect(policy.refundPercentAt(def, null, START)).toBe(0)
  })
  it('"no refunds" is 0 even a year out', () => {
    expect(policy.refundPercentAt(policy.NO_REFUNDS_POLICY, START, START - 365 * 24 * H)).toBe(0)
  })

  const tiered = policy.normalizeRefundPolicy(std(168, [[24, 50]]))
  it.each([
    ['8 days out', START - 192 * H, 100],
    ['exactly 7 days', START - 168 * H, 100],
    ['7 days less a second', START - 168 * H + 1000, 50],
    ['3 days out', START - 72 * H, 50],
    ['exactly 24h', START - 24 * H, 50],
    ['23h59', START - 24 * H + 60_000, 0],
  ])('full / 50%% / none: %s', (_l, now, pct) => {
    expect(policy.refundPercentAt(tiered, START, now)).toBe(pct)
  })

  const two = policy.normalizeRefundPolicy(std(168, [[48, 50], [24, 25]]))
  it.each([
    [START - 100 * H, 50],
    [START - 48 * H, 50],
    [START - 30 * H, 25],
    [START - 24 * H, 25],
    [START - 2 * H, 0],
  ])('two windows at %p → %p%%', (now, pct) => {
    expect(policy.refundPercentAt(two, START, now)).toBe(pct)
  })

  it('a deadline is an instant: the same in every time zone', () => {
    const steps = policy.refundSchedule(def, START)
    expect(steps).toEqual([{ percent: 100, untilMs: START - 24 * H }])
    expect(policy.lastRefundableMs(def, START)).toBe(START - 24 * H)
    expect(policy.lastRefundableMs(policy.NO_REFUNDS_POLICY, START)).toBeNull()
  })
})

describe('printing the policy in the event time zone', () => {
  const t = (key: string, vars?: Record<string, string | number>) => {
    const en: Record<string, string> = {
      'refundPolicy.label': 'Refunds',
      'refundPolicy.none': 'No refunds',
      'refundPolicy.fullUntil': 'full until {{date}}',
      'refundPolicy.percentUntil': '{{percent}}% until {{date}}',
      'refundPolicy.noneAfter': 'none after',
    }
    return (en[key] || key).replace(/{{(\w+)}}/g, (_m, k) => String(vars?.[k] ?? ''))
  }

  it('prints the owner example in Vancouver time', () => {
    const line = policy.describeRefundPolicy(policy.STANDARD_24H_POLICY, START, 'en-US', 'America/Vancouver', t)
    expect(line).toBe('Refunds: full until Dec 11, 11:00 AM PST; none after')
  })
  it('the same instant prints in Montréal as 2:00 PM EST', () => {
    const line = policy.describeRefundPolicy(policy.STANDARD_24H_POLICY, START, 'en-US', 'America/Toronto', t)
    expect(line).toBe('Refunds: full until Dec 11, 2:00 PM EST; none after')
  })
  it('prints the partial window', () => {
    const line = policy.describeRefundPolicy(policy.normalizeRefundPolicy(std(168, [[24, 50]])), START, 'en-US', 'America/Vancouver', t)
    expect(line).toBe('Refunds: full until Dec 5, 11:00 AM PST; 50% until Dec 11, 11:00 AM PST; none after')
  })
  it('prints "No refunds"', () => {
    expect(policy.describeRefundPolicy(policy.NO_REFUNDS_POLICY, START, 'en', 'UTC', t)).toBe('Refunds: No refunds')
  })
  it('an unknown zone falls back to UTC instead of throwing', () => {
    expect(policy.formatRefundDeadline(START, 'en-US', 'Not/AZone')).toContain('7:00 PM')
  })
})

describe('the composer model', () => {
  it('reads presets back', () => {
    expect(policy.cutoffChoiceOf(policy.normalizeRefundPolicy(std(24)))).toBe('24')
    expect(policy.cutoffChoiceOf(policy.normalizeRefundPolicy(std(168)))).toBe('168')
    expect(policy.cutoffChoiceOf(policy.normalizeRefundPolicy(std(72)))).toBe('custom')
    expect(policy.cutoffChoiceOf(policy.NO_REFUNDS_POLICY)).toBe('none')
  })
  it('custom cutoffs in hours or days', () => {
    expect(policy.cutoffHoursFrom('3', 'days')).toBe(72)
    expect(policy.cutoffHoursFrom(36, 'hours')).toBe(36)
    expect(policy.cutoffHoursFrom('1.5', 'days')).toBeNull()
    expect(policy.cutoffHoursFrom('400', 'days')).toBeNull()
    expect(policy.cutoffHoursFrom('', 'hours')).toBeNull()
  })
})

describe('purchase snapshot encoding (Stripe metadata)', () => {
  it.each([std(24), std(0), std(168, [[24, 50]]), std(168, [[48, 50], [24, 25]])])('round-trips %j', (p) => {
    const n = policy.normalizeRefundPolicy(p)
    expect(policy.decodeRefundPolicy(policy.encodeRefundPolicy(n))).toEqual(n)
  })
  it('round-trips "no refunds"', () => {
    expect(policy.encodeRefundPolicy(policy.NO_REFUNDS_POLICY)).toBe('n')
    expect(policy.decodeRefundPolicy('n')).toEqual(policy.NO_REFUNDS_POLICY)
  })
  it('refuses junk (fulfillment then falls back to the event policy)', () => {
    expect(policy.decodeRefundPolicy('')).toBeNull()
    expect(policy.decodeRefundPolicy('abc')).toBeNull()
    expect(policy.decodeRefundPolicy('24;48:50')).toBeNull() // window not after the cutoff
    expect(policy.decodeRefundPolicy(undefined)).toBeNull()
  })
})

describe('event-wide capacity', () => {
  it('caps the tier total', () => {
    expect(capacity.effectiveEventCapacity({ capacity: 150, capacity_total: 100 })).toBe(100)
    expect(capacity.effectiveEventCapacity({ capacity: 80, capacity_total: 100 })).toBe(80)
    expect(capacity.effectiveEventCapacity({ capacity: 0, capacity_total: 100 })).toBe(100)
    expect(capacity.effectiveEventCapacity({ capacity: 150 })).toBe(150)
    expect(capacity.effectiveEventCapacity({ max_tickets: 40, capacity: 150, capacity_total: 100 })).toBe(40)
    expect(capacity.effectiveEventCapacity({ capacity: 0, capacity_total: 0 })).toBeNull()
    expect(capacity.effectiveEventCapacity(null)).toBeNull()
  })
  it('the pages print the capped total', () => {
    expect(capacity.displayTotalTickets({ total_tickets: 150, capacity_total: 100 })).toBe(100)
    expect(capacity.displayTotalTickets({ total_tickets: 0, capacity_total: 100 })).toBe(100)
    expect(capacity.displayTotalTickets({ total_tickets: 150 })).toBe(150)
  })
  it('validates what the organizer typed', () => {
    expect(capacity.validateCapacityTotal('', 10)).toEqual({ ok: true, value: null })
    expect(capacity.validateCapacityTotal('0', 10)).toEqual({ ok: true, value: null })
    expect(capacity.validateCapacityTotal('100', 10)).toEqual({ ok: true, value: 100 })
    expect(capacity.validateCapacityTotal('10', 10)).toEqual({ ok: true, value: 10 })
    expect(capacity.validateCapacityTotal('9', 10)).toEqual({ ok: false, error: 'below_sold', min: 10 })
    expect(capacity.validateCapacityTotal('1.5', 0)).toEqual({ ok: false, error: 'not_whole' })
    expect(capacity.validateCapacityTotal('2000000', 0)).toEqual({ ok: false, error: 'too_big' })
  })
})

describe('the app mirrors are byte-for-byte', () => {
  it.each([
    ['lib/tickets/refundPolicy.ts', 'mobile/lib/refundPolicy.ts'],
    ['lib/events/capacityTotal.ts', 'mobile/lib/capacityTotal.ts'],
  ])('%s = %s', (web, app) => {
    const root = join(__dirname, '..')
    expect(readFileSync(join(root, app), 'utf8')).toBe(readFileSync(join(root, web), 'utf8'))
  })
})

describe('firestore.rules constrain both fields', () => {
  const rules = readFileSync(join(__dirname, '..', 'firestore.rules'), 'utf8')
  const ev = rules.slice(rules.indexOf('match /events/{eventId}'), rules.indexOf('match /members/{memberId}'))
  const create = ev.slice(ev.indexOf('allow create'), ev.indexOf('allow update'))
  const update = ev.slice(ev.indexOf('allow update'), ev.indexOf('allow delete'))

  it('refund_policy is shape-checked on create and update', () => {
    expect(rules).toContain('function refundPolicyOk(data)')
    expect(create).toContain('refundPolicyOk(request.resource.data)')
    expect(update).toContain('refundPolicyOk(request.resource.data)')
    expect(rules).toContain("data.refund_policy.keys().hasOnly(['v', 'kind', 'full_until_hours', 'partial'])")
    expect(rules).toContain('data.refund_policy.partial.size() <= 2')
    expect(rules).toContain('w.percent >= 1 && w.percent <= 99')
  })
  it('capacity_total cannot go below what has sold', () => {
    expect(rules).toContain('function capacityTotalOk(data, sold)')
    expect(create).toContain('capacityTotalOk(request.resource.data, 0)')
    expect(update).toContain("capacityTotalOk(request.resource.data, resource.data.get('tickets_sold', 0))")
    expect(rules).toContain('data.capacity_total == 0 || data.capacity_total >= sold')
  })
})
