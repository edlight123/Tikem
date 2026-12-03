/**
 * First AND last name on every registration. Pure (no server imports), so the
 * browser can use it too; the saving half lives in lib/guest/full-name.ts.
 */

/** Trim, collapse inner whitespace, cap the length. */
export function cleanFullName(raw: unknown): string {
  return String(raw ?? '').replace(/\s+/g, ' ').trim().slice(0, 120)
}

/** At least two words, each with a letter in it ("Amina Diallo", "J. Smith"; not "Amina" or "Amina ."). */
export function isFullName(raw: unknown): boolean {
  const parts = cleanFullName(raw).split(' ').filter(Boolean)
  return parts.length >= 2 && parts.every((p) => /\p{L}/u.test(p))
}

export const FULL_NAME_REQUIRED = {
  error: 'Please add your first and last name.',
  code: 'full_name_required',
} as const
