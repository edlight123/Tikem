/**
 * HTML entities in event text, decoded (TestFlight 2026-11-27: an imported
 * title read "Virtual Ladies&#8217; Dua Nudba", and its poster
 * "LADIES&#8217;"). WordPress calendars (The Events Calendar's REST API),
 * iCal feeds and event pages send titles HTML-encoded; Tikèm stores plain text.
 *
 * The server decodes at import time; the app decodes again where text is
 * shown (posters, cards, the event page) as a safety net for
 * anything stored before. Twin of the website lib/text/entities.ts; keep the two in step.
 */

const NAMED: Record<string, string> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
  ndash: '–', mdash: '—', hellip: '…', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“',
  sbquo: '‚', bdquo: '„', laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›', prime: '′', Prime: '″',
  middot: '·', bull: '•', copy: '©', reg: '®', trade: '™', deg: '°', times: '×', divide: '÷',
  euro: '€', pound: '£', cent: '¢', yen: '¥', sect: '§', para: '¶', frac12: '½', frac14: '¼', frac34: '¾',
  iexcl: '¡', iquest: '¿', shy: '', zwj: '‍', zwnj: '‌', ensp: ' ', emsp: ' ', thinsp: ' ',
  aacute: 'á', agrave: 'à', acirc: 'â', atilde: 'ã', auml: 'ä', aring: 'å', aelig: 'æ', ccedil: 'ç',
  eacute: 'é', egrave: 'è', ecirc: 'ê', euml: 'ë', iacute: 'í', igrave: 'ì', icirc: 'î', iuml: 'ï',
  ntilde: 'ñ', oacute: 'ó', ograve: 'ò', ocirc: 'ô', otilde: 'õ', ouml: 'ö', oslash: 'ø', oelig: 'œ',
  uacute: 'ú', ugrave: 'ù', ucirc: 'û', uuml: 'ü', yacute: 'ý', yuml: 'ÿ', szlig: 'ß',
  Aacute: 'Á', Agrave: 'À', Acirc: 'Â', Atilde: 'Ã', Auml: 'Ä', Aring: 'Å', AElig: 'Æ', Ccedil: 'Ç',
  Eacute: 'É', Egrave: 'È', Ecirc: 'Ê', Euml: 'Ë', Iacute: 'Í', Igrave: 'Ì', Icirc: 'Î', Iuml: 'Ï',
  Ntilde: 'Ñ', Oacute: 'Ó', Ograve: 'Ò', Ocirc: 'Ô', Otilde: 'Õ', Ouml: 'Ö', Oslash: 'Ø', OElig: 'Œ',
  Uacute: 'Ú', Ugrave: 'Ù', Ucirc: 'Û', Uuml: 'Ü', Yacute: 'Ý',
}

const ENTITY = /&(#[xX][0-9a-fA-F]{1,6}|#\d{1,7}|[a-zA-Z][a-zA-Z0-9]{1,8});/g

function once(s: string): string {
  return s.replace(ENTITY, (m, code: string) => {
    if (code[0] === '#') {
      const n = code[1] === 'x' || code[1] === 'X' ? parseInt(code.slice(2), 16) : parseInt(code.slice(1), 10)
      // Control characters and surrogates stay encoded (never a broken string).
      if (!Number.isFinite(n) || n < 32 || n > 0x10ffff || (n >= 0xd800 && n <= 0xdfff) || (n >= 0x7f && n < 0xa0)) return m
      return String.fromCodePoint(n)
    }
    // Exact case first (&Eacute; vs &eacute;), then any case (&AMP;).
    return NAMED[code] ?? NAMED[code.toLowerCase()] ?? m
  })
}

/**
 * "&#8217;" "&#x2019;" "&rsquo;" "&amp;" → their characters. Twice, since
 * imports sometimes double-encode ("&amp;#8217;"). Text without an entity is
 * returned as is; an unknown name ("&foo;") is left alone.
 */
export function decodeEntities(s: string): string {
  if (typeof s !== 'string' || s.indexOf('&') < 0) return s
  return once(once(s))
}

/** Whether text still holds an entity decodeEntities would change (the backfill's test). */
export function hasEntities(s: unknown): boolean {
  return typeof s === 'string' && s.indexOf('&') >= 0 && decodeEntities(s) !== s
}

/** An event's text fields decoded (title, description, venue, organizer name); other fields as they are. */
export function decodeEventText<T extends Record<string, any>>(e: T): T {
  if (!e || typeof e !== 'object') return e
  let out: T | null = null
  for (const k of EVENT_TEXT_FIELDS) {
    const v = e[k]
    if (typeof v === 'string' && v.indexOf('&') >= 0) {
      const d = decodeEntities(v)
      if (d !== v) {
        out = out || ({ ...e } as T)
        ;(out as any)[k] = d
      }
    }
  }
  return out || e
}

/** The stored event fields that hold imported text. */
export const EVENT_TEXT_FIELDS = ['title', 'description', 'venue_name', 'organizer_name'] as const

/** The fields of one stored event that still hold entities, with their clean values (the backfill). */
export function entityFixes(d: Record<string, any> | null | undefined): Record<string, string> {
  const out: Record<string, string> = {}
  for (const f of EVENT_TEXT_FIELDS) if (hasEntities(d?.[f])) out[f] = decodeEntities(d![f])
  return out
}
