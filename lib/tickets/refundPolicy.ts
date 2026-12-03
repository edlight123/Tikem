/**
 * The organizer's refund policy: when a ticket holder may cancel and how much
 * of the ticket comes back. ONE rule for the web composer, the app composer
 * (mobile/lib/refundPolicy.ts is a byte-for-byte mirror, pinned by
 * __tests__/refund-policy-parity.test.ts), the event page, checkout, the
 * ticket and the self-cancel route. Pure: no imports, no I/O.
 *
 * SHAPE (events.refund_policy, firestore.rules refundPolicyOk):
 *   { v: 1, kind: 'standard' | 'none', full_until_hours, partial: [{ until_hours, percent }] }
 *
 *   - 'none'      no refunds, ever (a cancel still frees the seat)
 *   - 'standard'  a full refund until `full_until_hours` before the start; then
 *                 each partial window in turn (`percent` until `until_hours`
 *                 before the start); nothing after the last one
 *
 * Example: { full_until_hours: 168, partial: [{ until_hours: 24, percent: 50 }] }
 * reads "full until 7 days before; 50% between 7 days and 24 hours; nothing
 * in the last 24 hours".
 *
 * BOUNDARIES. A deadline is INCLUSIVE: exactly 24 hours before the start is
 * still "until 24 hours before". The event's start is an instant, so the time
 * zone only changes how a deadline is PRINTED, never when it falls.
 *
 * "Full" is the policy's word for the ticket price: that is what comes back on
 * a holder's own cancellation (Tikèm's service fee is kept; Tikèm absorbs the
 * card processing), lib/tickets/selfCancelTerms.ts.
 *
 * DEFAULT (Tikèm, 2026-12-03): an event without a policy keeps today's
 * behaviour: no refunds through Tikèm (holders may still ask the organizer
 * through the refund-request flow). Only a policy the organizer picked is
 * snapshotted (refundPolicySnapshot) and lets holders self-cancel for money.
 * normalizeRefundPolicy reads anything missing or invalid as "no refunds".
 */

export type RefundPolicyWindow = { until_hours: number; percent: number }

export type RefundPolicy = {
  v: 1
  kind: 'standard' | 'none'
  /** A full refund while the start is at least this many hours away. */
  full_until_hours: number
  /** Up to MAX_PARTIAL_WINDOWS, strictly later (smaller until_hours) and smaller percent each. */
  partial: RefundPolicyWindow[]
}

export const DEFAULT_REFUND_CUTOFF_HOURS = 24
/** One year: the longest cutoff a composer accepts. */
export const MAX_REFUND_POLICY_HOURS = 8760
export const MAX_PARTIAL_WINDOWS = 2
/** The composer's presets: 24 hours, 48 hours, 7 days. Anything else is "custom". */
export const REFUND_CUTOFF_PRESETS = [24, 48, 168] as const

/** The composer's first preset: a full refund until 24 hours before the start. */
export const STANDARD_24H_POLICY: RefundPolicy = {
  v: 1,
  kind: 'standard',
  full_until_hours: DEFAULT_REFUND_CUTOFF_HOURS,
  partial: [],
}

export const NO_REFUNDS_POLICY: RefundPolicy = { v: 1, kind: 'none', full_until_hours: 0, partial: [] }

/** What an event with no policy (or an invalid one) reads as: no refunds through Tikèm. */
export const DEFAULT_REFUND_POLICY: RefundPolicy = NO_REFUNDS_POLICY

export type RefundPolicyError =
  | 'shape'
  /** A cutoff that is not a whole number of hours in [0, MAX_REFUND_POLICY_HOURS]. */
  | 'hours'
  /** A partial percentage that is not a whole number in [1, 99]. */
  | 'percent'
  /** Windows out of order: each must end later than the one before, at a smaller percentage. */
  | 'order'
  | 'too_many'

const HOUR_MS = 3_600_000

function wholeIn(v: unknown, min: number, max: number): v is number {
  return typeof v === 'number' && Number.isInteger(v) && v >= min && v <= max
}

/** Validate a policy exactly as firestore.rules does. */
export function validateRefundPolicy(
  raw: unknown
): { ok: true; policy: RefundPolicy } | { ok: false; error: RefundPolicyError } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ok: false, error: 'shape' }
  const r = raw as Record<string, unknown>
  const allowed = ['v', 'kind', 'full_until_hours', 'partial']
  if (Object.keys(r).some((k) => !allowed.includes(k))) return { ok: false, error: 'shape' }
  if (r.v !== 1) return { ok: false, error: 'shape' }
  if (r.kind !== 'standard' && r.kind !== 'none') return { ok: false, error: 'shape' }
  if (!Array.isArray(r.partial)) return { ok: false, error: 'shape' }
  if (!wholeIn(r.full_until_hours, 0, MAX_REFUND_POLICY_HOURS)) return { ok: false, error: 'hours' }
  if (r.kind === 'none') {
    if (r.full_until_hours !== 0 || r.partial.length !== 0) return { ok: false, error: 'shape' }
    return { ok: true, policy: { ...NO_REFUNDS_POLICY } }
  }
  if (r.partial.length > MAX_PARTIAL_WINDOWS) return { ok: false, error: 'too_many' }
  const partial: RefundPolicyWindow[] = []
  let prevHours = r.full_until_hours
  let prevPercent = 100
  for (const w of r.partial) {
    if (!w || typeof w !== 'object' || Array.isArray(w)) return { ok: false, error: 'shape' }
    const win = w as Record<string, unknown>
    if (Object.keys(win).some((k) => k !== 'until_hours' && k !== 'percent')) return { ok: false, error: 'shape' }
    if (!wholeIn(win.until_hours, 0, MAX_REFUND_POLICY_HOURS)) return { ok: false, error: 'hours' }
    if (!wholeIn(win.percent, 1, 99)) return { ok: false, error: 'percent' }
    if (win.until_hours >= prevHours || win.percent >= prevPercent) return { ok: false, error: 'order' }
    partial.push({ until_hours: win.until_hours, percent: win.percent })
    prevHours = win.until_hours
    prevPercent = win.percent
  }
  return { ok: true, policy: { v: 1, kind: 'standard', full_until_hours: r.full_until_hours, partial } }
}

/** The policy to apply: a valid stored one, else the default (no refunds). */
export function normalizeRefundPolicy(raw: unknown): RefundPolicy {
  const res = validateRefundPolicy(raw)
  return res.ok ? res.policy : { ...DEFAULT_REFUND_POLICY, partial: [] }
}

/**
 * The policy the ORGANIZER set, or null when they set none (or it is invalid).
 * What every ticket issuer snapshots: an event without a policy issues tickets
 * with refund_policy null, which never self-cancel for money.
 */
export function refundPolicySnapshot(raw: unknown): RefundPolicy | null {
  const res = validateRefundPolicy(raw)
  return res.ok ? res.policy : null
}

/**
 * The marker a ticket / order carries when it was sold with NO policy set.
 * Final: a policy the organizer adds later never applies to it. Only a ticket
 * with no refund_policy field at all (sold before snapshots existed) may fall
 * back to the event's current policy.
 */
export const UNSET_REFUND_POLICY = 'unset' as const
export type RefundPolicyStamp = RefundPolicy | typeof UNSET_REFUND_POLICY

/** What a ticket issuer writes as refund_policy: the organizer's policy, or the 'unset' marker. */
export function refundPolicyStamp(eventPolicy: unknown): RefundPolicyStamp {
  return refundPolicySnapshot(eventPolicy) ?? UNSET_REFUND_POLICY
}

/** PaymentIntent metadata value for "sold with no policy" (decodeRefundPolicyStamp reads it). */
export const UNSET_REFUND_POLICY_CODE = 'none'

/** Encode a stamp for Stripe metadata: 'none' = sold with no policy, else encodeRefundPolicy. */
export function encodeRefundPolicyStamp(stamp: RefundPolicyStamp): string {
  return stamp === UNSET_REFUND_POLICY ? UNSET_REFUND_POLICY_CODE : encodeRefundPolicy(stamp)
}

/**
 * Read a PaymentIntent's stamp back: 'none' is final ('unset'), a policy code
 * decodes, and anything else (absent: a PaymentIntent made before stamps) is
 * undefined, so the caller may fall back to the event.
 */
export function decodeRefundPolicyStamp(raw: unknown): RefundPolicyStamp | undefined {
  const s = String(raw ?? '').trim()
  if (s === UNSET_REFUND_POLICY_CODE) return UNSET_REFUND_POLICY
  return decodeRefundPolicy(s) ?? undefined
}

/** The share of the ticket price (0..100) a cancellation at `nowMs` gets back. */
export function refundPercentAt(policy: RefundPolicy, startMs: number | null, nowMs: number): number {
  if (policy.kind === 'none') return 0
  if (startMs === null || !Number.isFinite(startMs) || nowMs >= startMs) return 0
  const msBefore = startMs - nowMs
  if (msBefore >= policy.full_until_hours * HOUR_MS) return 100
  for (const w of policy.partial) {
    if (msBefore >= w.until_hours * HOUR_MS) return w.percent
  }
  return 0
}

/** One step of the schedule: `percent` back while now <= untilMs. */
export type RefundStep = { percent: number; untilMs: number }

/**
 * The policy as absolute deadlines for one start time, in order. Empty for
 * "no refunds" (or an unknown start).
 */
export function refundSchedule(policy: RefundPolicy, startMs: number | null): RefundStep[] {
  if (policy.kind === 'none' || startMs === null || !Number.isFinite(startMs)) return []
  return [
    { percent: 100, untilMs: startMs - policy.full_until_hours * HOUR_MS },
    ...policy.partial.map((w) => ({ percent: w.percent, untilMs: startMs - w.until_hours * HOUR_MS })),
  ]
}

/** The last moment anything comes back, or null when nothing ever does. */
export function lastRefundableMs(policy: RefundPolicy, startMs: number | null): number | null {
  const steps = refundSchedule(policy, startMs)
  return steps.length ? steps[steps.length - 1].untilMs : null
}

/**
 * A deadline as the buyer reads it, in the EVENT's time zone with its
 * abbreviation ("Dec 11, 11:00 AM PST"). An unknown zone falls back to UTC
 * rather than the reader's own clock.
 */
export function formatRefundDeadline(ms: number, lang: string, timeZone?: string | null): string {
  const opts: Intl.DateTimeFormatOptions = {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
    timeZoneName: 'short',
    // Haiti reads 12-hour times in every language (owner rule).
    ...(timeZone === 'America/Port-au-Prince' ? { hour12: true } : {}),
  }
  // Kreyol has no Intl data: print its dates the French way.
  const code = String(lang || 'en').slice(0, 2).toLowerCase()
  const locale = code === 'ht' ? 'fr' : lang || 'en'
  try {
    return new Intl.DateTimeFormat(locale, { ...opts, timeZone: timeZone || 'UTC' }).format(new Date(ms))
  } catch {
    return new Intl.DateTimeFormat('en', { ...opts, timeZone: 'UTC' }).format(new Date(ms))
  }
}

/**
 * Build the one-line summary: "Refunds: full until Dec 11, 11:00 AM PST; none after".
 * `t` is the caller's translator for the refundPolicy.* keys (web: tickets
 * namespace; app: the refundPolicy section), so the sentence order stays the
 * same in every language and only the pieces are translated.
 */
export function describeRefundPolicy(
  policy: RefundPolicy,
  startMs: number | null,
  lang: string,
  timeZone: string | null | undefined,
  t: (key: string, vars?: Record<string, string | number>) => string
): string {
  const steps = refundSchedule(policy, startMs)
  if (steps.length === 0) return `${t('refundPolicy.label')}: ${t('refundPolicy.none')}`
  const parts = steps.map((s) =>
    s.percent === 100
      ? t('refundPolicy.fullUntil', { date: formatRefundDeadline(s.untilMs, lang, timeZone) })
      : t('refundPolicy.percentUntil', { percent: s.percent, date: formatRefundDeadline(s.untilMs, lang, timeZone) })
  )
  return `${t('refundPolicy.label')}: ${parts.join('; ')}; ${t('refundPolicy.noneAfter')}`
}

// ── The composer's editing model ────────────────────────────────────────────

/** The cutoff picker's choice. 'custom' carries its hours in the form state. */
export type RefundCutoffChoice = 'none' | '24' | '48' | '168' | 'custom'

export function cutoffChoiceOf(policy: RefundPolicy): RefundCutoffChoice {
  if (policy.kind === 'none') return 'none'
  const preset = REFUND_CUTOFF_PRESETS.find((h) => h === policy.full_until_hours)
  return preset ? (String(preset) as RefundCutoffChoice) : 'custom'
}

/**
 * A custom cutoff typed as a number of hours or days, in whole hours
 * (null when it is not a valid cutoff).
 */
export function cutoffHoursFrom(amount: unknown, unit: 'hours' | 'days'): number | null {
  const raw = typeof amount === 'number' ? String(amount) : String(amount ?? '').trim()
  if (raw === '') return null
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 0 || !Number.isInteger(n)) return null
  const hours = unit === 'days' ? n * 24 : n
  return hours <= MAX_REFUND_POLICY_HOURS ? hours : null
}

// ── Purchase snapshot ───────────────────────────────────────────────────────

/**
 * A compact encoding for Stripe metadata (values are capped at 500 chars):
 * "n" = no refunds, else "<full>" then ";<hours>:<percent>" per partial window.
 * The snapshot a buyer paid under travels on the PaymentIntent, so a policy
 * edited while they were paying never changes their terms.
 */
export function encodeRefundPolicy(policy: RefundPolicy): string {
  if (policy.kind === 'none') return 'n'
  return [String(policy.full_until_hours), ...policy.partial.map((w) => `${w.until_hours}:${w.percent}`)].join(';')
}

export function decodeRefundPolicy(raw: unknown): RefundPolicy | null {
  const s = String(raw ?? '').trim()
  if (!s) return null
  if (s === 'n') return { ...NO_REFUNDS_POLICY, partial: [] }
  const [full, ...windows] = s.split(';')
  if (!/^\d{1,4}$/.test(full)) return null
  const partial: RefundPolicyWindow[] = []
  for (const w of windows) {
    const m = /^(\d{1,4}):(\d{1,2})$/.exec(w)
    if (!m) return null
    partial.push({ until_hours: Number(m[1]), percent: Number(m[2]) })
  }
  const res = validateRefundPolicy({ v: 1, kind: 'standard', full_until_hours: Number(full), partial })
  return res.ok ? res.policy : null
}

// ── The composers' form state (web and app share it) ───────────────────────

export type RefundUnit = 'hours' | 'days'

export type RefundPolicyDraft = {
  choice: RefundCutoffChoice
  /** The custom cutoff as typed, in `customUnit`. */
  customAmount: string
  customUnit: RefundUnit
  /** Partial windows as typed: `percent` back until `amount` `unit` before the start. */
  partial: Array<{ amount: string; unit: RefundUnit; percent: string }>
}

function asAmount(hours: number): { amount: string; unit: RefundUnit } {
  return hours > 0 && hours % 24 === 0 ? { amount: String(hours / 24), unit: 'days' } : { amount: String(hours), unit: 'hours' }
}

export function draftFromPolicy(policy: RefundPolicy): RefundPolicyDraft {
  const choice = cutoffChoiceOf(policy)
  const custom = asAmount(policy.full_until_hours)
  return {
    choice,
    customAmount: choice === 'custom' ? custom.amount : '',
    customUnit: choice === 'custom' ? custom.unit : 'days',
    partial: policy.kind === 'none' ? [] : policy.partial.map((w) => ({ ...asAmount(w.until_hours), percent: String(w.percent) })),
  }
}

/** The policy a form describes, validated exactly as the rules will. */
export function policyFromDraft(
  draft: RefundPolicyDraft
): { ok: true; policy: RefundPolicy } | { ok: false; error: RefundPolicyError } {
  if (draft.choice === 'none') return { ok: true, policy: { ...NO_REFUNDS_POLICY, partial: [] } }
  const full = draft.choice === 'custom' ? cutoffHoursFrom(draft.customAmount, draft.customUnit) : Number(draft.choice)
  if (full === null) return { ok: false, error: 'hours' }
  const partial: RefundPolicyWindow[] = []
  for (const w of draft.partial) {
    const hours = cutoffHoursFrom(w.amount, w.unit)
    if (hours === null) return { ok: false, error: 'hours' }
    const pct = String(w.percent ?? '').trim()
    if (!/^\d{1,2}$/.test(pct)) return { ok: false, error: 'percent' }
    partial.push({ until_hours: hours, percent: Number(pct) })
  }
  return validateRefundPolicy({ v: 1, kind: 'standard', full_until_hours: full, partial })
}
