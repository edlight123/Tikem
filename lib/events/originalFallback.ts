/**
 * The poster's kept original (lib/posterOriginal) is a best effort: it must
 * never be the reason an event save fails. When Firestore refuses a write that
 * carried one, the composer writes again without it, so the poster and every
 * other change still save. An Adjust once failed the whole save with "Missing
 * or insufficient permissions" (Stephanie, 2026-11-26). Same rule as the
 * app's mobile/lib/eventSave writeWithOriginalFallback.
 */

/** A Firestore refusal (the SDK's code, or its message when the code is lost on the way). */
export function isPermissionDenied(error: unknown): boolean {
  const e = error as { code?: unknown; message?: unknown } | null | undefined
  const code = String(e?.code || '')
  return code === 'permission-denied' || code === 'firestore/permission-denied' || /insufficient permissions/i.test(String(e?.message || ''))
}

/** Does this event write carry a kept original? */
export function carriesOriginal(data: Record<string, any>): boolean {
  return data.banner_original_url != null || data.banner_crop != null
}

/** The same write without the kept original. */
export function withoutOriginal<T extends Record<string, any>>(data: T): T {
  return { ...data, banner_original_url: null, banner_crop: null }
}

/** Retry once without the original when the write was refused and carried one. */
export function shouldRetryWithoutOriginal(error: unknown, data: Record<string, any>): boolean {
  return !!error && carriesOriginal(data) && isPermissionDenied(error)
}
