/**
 * Draws: the pure rules (docs/specs/draws-and-bonus-entries.md).
 */

import {
  BONUS_ENTRIES_MAX,
  drawConfirmHours,
  drawEntriesOpen,
  effectiveDrawStatus,
  entryWeight,
  isDrawEvent,
  newRefCode,
  pickDrawWinners,
} from '@/lib/draws/rules'

/** A deterministic random source (mulberry32). */
function seeded(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

describe('settings', () => {
  it('is a draw only on an approval event with selection_mode draw', () => {
    expect(isDrawEvent({ requires_approval: true, selection_mode: 'draw' })).toBe(true)
    expect(isDrawEvent({ requires_approval: false, selection_mode: 'draw' })).toBe(false)
    expect(isDrawEvent({ requires_approval: true })).toBe(false)
    expect(isDrawEvent(null)).toBe(false)
  })

  it('confirm hours: integer 2..6, default 3', () => {
    expect(drawConfirmHours({})).toBe(3)
    expect(drawConfirmHours({ draw_confirm_hours: 6 })).toBe(6)
    expect(drawConfirmHours({ draw_confirm_hours: 1 })).toBe(2)
    expect(drawConfirmHours({ draw_confirm_hours: 24 })).toBe(6)
    expect(drawConfirmHours({ draw_confirm_hours: 'x' })).toBe(3)
    expect(drawConfirmHours({ draw_confirm_hours: 4.7 })).toBe(4)
  })

  it('entries are open until draw_closes_at or the host closes the draw', () => {
    const now = Date.parse('2026-12-10T12:00:00Z')
    expect(drawEntriesOpen({}, now)).toBe(true)
    expect(drawEntriesOpen({ draw_closes_at: '2026-12-11T00:00:00Z' }, now)).toBe(true)
    expect(drawEntriesOpen({ draw_closes_at: '2026-12-10T11:59:59Z' }, now)).toBe(false)
    expect(drawEntriesOpen({ draw_closed: true }, now)).toBe(false)
    expect(drawEntriesOpen({ draw_closes_at: 'garbage' }, now)).toBe(true)
  })
})

describe('entries', () => {
  it('weight is 1 + bonus, bonus capped', () => {
    expect(entryWeight({})).toBe(1)
    expect(entryWeight({ bonus_entries: 2 })).toBe(3)
    expect(entryWeight({ bonus_entries: 99 })).toBe(1 + BONUS_ENTRIES_MAX)
    expect(entryWeight({ bonus_entries: -3 })).toBe(1)
  })

  it('a selected entry past its window reads as expired', () => {
    const now = Date.parse('2026-12-10T12:00:00Z')
    expect(effectiveDrawStatus({ status: 'selected', confirm_by: '2026-12-10T13:00:00Z' }, now)).toBe('selected')
    expect(effectiveDrawStatus({ status: 'selected', confirm_by: '2026-12-10T11:00:00Z' }, now)).toBe('expired')
    expect(effectiveDrawStatus({ status: 'approving' }, now)).toBe('pending')
    expect(effectiveDrawStatus({ status: 'confirming' }, now)).toBe('selected')
    expect(effectiveDrawStatus({ status: 'approved' }, now)).toBe('approved')
  })

  it('ref codes are 8 unambiguous characters', () => {
    const code = newRefCode(seeded(1))
    expect(code).toMatch(/^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/)
    expect(newRefCode(seeded(1))).toBe(code)
    expect(newRefCode(seeded(2))).not.toBe(code)
  })
})

describe('pickDrawWinners', () => {
  const pool = (n: number, extra: (i: number) => Record<string, any> = () => ({})) =>
    Array.from({ length: n }, (_, i) => ({ id: `e${i}`, weight: 1, quantity: 1, ...extra(i) }))

  it('never picks more seats than the budget', () => {
    const won = pickDrawWinners(pool(100), { seatBudget: 10 }, seeded(7))
    expect(won).toHaveLength(10)
    expect(new Set(won).size).toBe(10)
  })

  it('takes everyone when the pool is smaller than the budget', () => {
    expect(pickDrawWinners(pool(3), { seatBudget: 10 }, seeded(7)).sort()).toEqual(['e0', 'e1', 'e2'])
  })

  it('counts a party against the budget and skips one that no longer fits', () => {
    const entries = [
      { id: 'big', weight: 1000, quantity: 3 },
      { id: 'a', weight: 1, quantity: 1 },
      { id: 'b', weight: 1, quantity: 1 },
    ]
    // Budget 2: the party of 3 can never fit, the two singles take the seats.
    expect(pickDrawWinners(entries, { seatBudget: 2 }, seeded(3)).sort()).toEqual(['a', 'b'])
  })

  it('respects maxPeople (unlimited-capacity events)', () => {
    expect(pickDrawWinners(pool(50), { seatBudget: Infinity, maxPeople: 5 }, seeded(9))).toHaveLength(5)
  })

  it('returns nothing for an empty budget or pool', () => {
    expect(pickDrawWinners(pool(5), { seatBudget: 0 }, seeded(1))).toEqual([])
    expect(pickDrawWinners([], { seatBudget: 5 }, seeded(1))).toEqual([])
  })

  it('a bonus entry raises the odds (weighted), roughly in proportion', () => {
    // 1 entrant with weight 6 against 99 with weight 1, one seat, many trials.
    const entries = [{ id: 'star', weight: 6, quantity: 1 }, ...pool(99)]
    const rand = seeded(42)
    let starWins = 0
    const trials = 4000
    for (let i = 0; i < trials; i++) {
      if (pickDrawWinners(entries, { seatBudget: 1 }, rand)[0] === 'star') starWins++
    }
    // Expected share 6/105 ≈ 5.7%; a weight-1 entrant gets ≈ 0.95%.
    const share = starWins / trials
    expect(share).toBeGreaterThan(0.04)
    expect(share).toBeLessThan(0.075)
  })
})
