/**
 * "Your event can't start in the past" applies only to a NEW start: when
 * creating, or when an edit MOVED the start. Editing anything else on an event
 * that already happened (its poster, its description) is never blocked by its
 * date. Ported from Tikra's validateEventForm startMovedIntoPast (2026-11-26).
 * Pure; tested in __tests__/start-in-past.test.ts.
 */

/** Within a minute counts as the same start (the composer rebuilds it from date and time fields). */
const SAME_START_MS = 60_000;

/**
 * Is this start in the past AND new (creating, or moved)? `now` and `start` are
 * epoch ms; `savedStart` is the start the edited event was loaded with (epoch
 * ms), null when creating.
 */
export function startMovedIntoPast(start: number, now: number | undefined, savedStart: number | null | undefined): boolean {
  if (typeof now !== 'number' || !Number.isFinite(now) || !Number.isFinite(start) || start >= now) return false;
  const saved = typeof savedStart === 'number' && Number.isFinite(savedStart) ? savedStart : null;
  return saved === null || Math.abs(saved - start) >= SAME_START_MS;
}
