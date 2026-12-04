/**
 * Draws and bonus entries: the PURE rules.
 *
 * Spec: docs/specs/draws-and-bonus-entries.md. A draw event is an
 * approval-list event (lib/events/approval) whose list is filled by a weighted
 * random draw. No Firestore here, so routes, the composer and the event page
 * can all import it. Mirrored for the app in mobile/lib/draws.ts (a parity
 * test keeps them equal).
 */

/** The most bonus entries one entrant can earn by bringing friends. */
export const BONUS_ENTRIES_MAX = 5

/** The winners' confirmation window, in hours. */
export const DRAW_CONFIRM_HOURS_MIN = 2
export const DRAW_CONFIRM_HOURS_MAX = 6
export const DRAW_CONFIRM_HOURS_DEFAULT = 3
/** The choices the composers offer. */
export const DRAW_CONFIRM_HOURS_OPTIONS = [2, 3, 4, 6] as const

export const DRAW_RUNS_COLLECTION = 'draw_runs'
export const DRAW_STATS_COLLECTION = 'draw_stats'

/** The query parameter that carries a personal link's code. */
export const DRAW_REF_PARAM = 'draw'

export type SelectionMode = 'host' | 'draw'

type DrawEventLike = {
  requires_approval?: unknown
  selection_mode?: unknown
  draw_confirm_hours?: unknown
  draw_closes_at?: unknown
  draw_closed?: unknown
  draw_show_count?: unknown
} | null | undefined

/** Is this event's approval list filled by a draw? */
export function isDrawEvent(event: DrawEventLike): boolean {
  return event?.requires_approval === true && event?.selection_mode === 'draw'
}

/** The winners' window in whole hours, clamped to 2..6 (default 3). */
export function drawConfirmHours(event: DrawEventLike): number {
  const n = Math.floor(Number(event?.draw_confirm_hours))
  if (!Number.isFinite(n)) return DRAW_CONFIRM_HOURS_DEFAULT
  return Math.min(DRAW_CONFIRM_HOURS_MAX, Math.max(DRAW_CONFIRM_HOURS_MIN, n))
}

/** Should the event page show "N people entered"? Default yes. */
export function drawShowsCount(event: DrawEventLike): boolean {
  return event?.draw_show_count !== false
}

function toMs(raw: unknown): number | null {
  if (raw == null || raw === '') return null
  const d =
    typeof (raw as any)?.toDate === 'function' ? (raw as any).toDate() : new Date(raw as any)
  const ms = d instanceof Date ? d.getTime() : NaN
  return Number.isFinite(ms) ? ms : null
}

/** The instant entries close, or null when they stay open until the host closes the draw. */
export function drawClosesAtMs(event: DrawEventLike): number | null {
  return toMs(event?.draw_closes_at)
}

/** May someone still enter? */
export function drawEntriesOpen(event: DrawEventLike, now: number): boolean {
  if (event?.draw_closed === true) return false
  const closes = drawClosesAtMs(event)
  return closes == null || now < closes
}

/** An entry's weight in the draw: 1 + its bonus entries (capped). */
export function entryWeight(doc: { bonus_entries?: unknown } | null | undefined): number {
  const b = Math.floor(Number(doc?.bonus_entries ?? 0))
  const bonus = Number.isFinite(b) ? Math.min(BONUS_ENTRIES_MAX, Math.max(0, b)) : 0
  return 1 + bonus
}

export type DrawStatus =
  | 'pending'
  | 'selected'
  | 'approved'
  | 'declined'
  | 'cancelled'
  | 'expired'
  | 'not_selected'

/**
 * The status a person should see. Transient states fold into their stable
 * neighbour, and a pick whose window has passed reads as expired even before
 * the sweep writes it.
 */
export function effectiveDrawStatus(
  doc: { status?: unknown; confirm_by?: unknown } | null | undefined,
  now: number
): DrawStatus {
  const s = String(doc?.status || 'pending')
  if (s === 'approving') return 'pending'
  if (s === 'confirming') return 'selected'
  if (s === 'selected') {
    const by = toMs(doc?.confirm_by)
    return by != null && now >= by ? 'expired' : 'selected'
  }
  if (['pending', 'approved', 'declined', 'cancelled', 'expired', 'not_selected'].includes(s)) return s as DrawStatus
  return 'pending'
}

/** Is a `selected` entry still inside its window? */
export function selectionLive(doc: { status?: unknown; confirm_by?: unknown }, now: number): boolean {
  const s = String(doc?.status || '')
  if (s === 'confirming') return true
  return s === 'selected' && effectiveDrawStatus(doc, now) === 'selected'
}

/** No 0/O, 1/I/L: people read these codes aloud. */
const REF_ALPHABET = '23456789ABCDEFGHJKMNPQRSTUVWXYZ'

/** An 8-character personal-link code. `rand` returns [0, 1). */
export function newRefCode(rand: () => number): string {
  let out = ''
  for (let i = 0; i < 8; i++) out += REF_ALPHABET[Math.floor(rand() * REF_ALPHABET.length) % REF_ALPHABET.length]
  return out
}

/** A code as a guest might type or paste it. Null when it cannot be one. */
export function normalizeRefCode(raw: unknown): string | null {
  const code = String(raw ?? '').trim().toUpperCase()
  return /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/.test(code) ? code : null
}

export interface DrawCandidate {
  id: string
  /** 1 + bonus entries. */
  weight: number
  /** Seats the entry takes: 1 + plus-ones. */
  quantity: number
}

/**
 * Weighted random sampling without replacement (Efraimidis–Spirakis): each
 * candidate gets key = u^(1/weight) and the highest keys win. A candidate
 * whose party no longer fits the remaining seat budget is skipped and the next
 * key is tried. Returns the winners' ids in draw order.
 */
export function pickDrawWinners(
  pool: DrawCandidate[],
  limits: { seatBudget: number; maxPeople?: number },
  rand: () => number
): string[] {
  let seats = Number.isFinite(limits.seatBudget) ? Math.max(0, Math.floor(limits.seatBudget)) : Infinity
  let people = limits.maxPeople == null ? Infinity : Math.max(0, Math.floor(limits.maxPeople))
  if (seats <= 0 || people <= 0 || pool.length === 0) return []
  const keyed = pool.map((c) => {
    const w = Math.max(1, Number(c.weight) || 1)
    // u in (0, 1]: a 0 would give every weight the same key.
    const u = 1 - rand()
    return { c, key: Math.pow(u, 1 / w) }
  })
  keyed.sort((a, b) => b.key - a.key)
  const won: string[] = []
  for (const { c } of keyed) {
    if (seats <= 0 || people <= 0) break
    const q = Math.max(1, Math.floor(Number(c.quantity) || 1))
    if (q > seats) continue
    won.push(c.id)
    seats -= q
    people -= 1
  }
  return won
}
