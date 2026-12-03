/**
 * Text folding for search matching (from Tikra's lib/search/tokens, the parts
 * organizer search needs). Pure.
 */

/** Shortest query word searched. */
export const MIN_PREFIX = 2
/** Longer query words are clipped to this. */
export const MAX_PREFIX = 12

/** Lowercase, accents and apostrophes folded, punctuation to spaces. */
export function fold(s: unknown): string {
  return String(s ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[’'`ʿʾ‘]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim()
}

export function words(s: unknown): string[] {
  return fold(s).split(' ').filter(Boolean)
}

/** The query as words to match (each clipped), longest first, at most six. */
export function queryTokens(q: unknown): string[] {
  const list = Array.from(new Set(words(q).filter((w) => w.length >= MIN_PREFIX).map((w) => w.slice(0, MAX_PREFIX))))
  return list.sort((a, b) => b.length - a.length).slice(0, 6)
}
