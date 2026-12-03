/**
 * Earnings > Statements: the acting org's monthly statement (sales, Tikèm
 * fees, refunds, payouts), as on the website's Finance page
 * (components/organizer/StatementsPanel.tsx, app/api/organizer/statements).
 *
 * The native build has no file-system module, so the app cannot save a
 * fetched file. It asks the server for a short-lived signed link instead
 * (POST /api/organizer/statements/link, sent with the user's ID token and the
 * acting org by backendJson) and opens that link in the system browser, which
 * downloads or previews the file. The server gates the link on the same
 * finance-view rule as the website and binds it to the acting org and user.
 */
import { API_BASE_URL, backendJson } from './backend';

/**
 * `url` is on the API's own origin. A plain prefix check on the exact origin,
 * followed by "/", "?", "#" or the end: React Native's URL class is
 * regex-based and reads userinfo tricks ("https://evil.com/@our.host")
 * differently from the network stack.
 */
export function isApiOrigin(url: string): boolean {
  const origin = (/^https?:\/\/[^/?#]+/i.exec(API_BASE_URL) || [''])[0].toLowerCase();
  if (!origin || origin.includes('@')) return false;
  const u = String(url || '');
  if (u.slice(0, origin.length).toLowerCase() !== origin) return false;
  const next = u.charAt(origin.length);
  return next === '' || next === '/' || next === '?' || next === '#';
}

export type StatementFormat = 'pdf' | 'csv';

/** The last `count` calendar months, newest first, as "YYYY-MM" (UTC, like the statements). */
export function recentStatementMonths(now: Date = new Date(), count = 12): string[] {
  const out: string[] = [];
  for (let i = 0; i < count; i++) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    out.push(`${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`);
  }
  return out;
}

/** "YYYY-MM", a real month from 2020 on, not in the future (mirrors lib/statements/monthly monthRange). */
export function isValidStatementMonth(month: unknown, now: Date = new Date()): month is string {
  const m = /^(\d{4})-(\d{2})$/.exec(String(month ?? ''));
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  if (mo < 1 || mo > 12 || y < 2020) return false;
  return Date.UTC(y, mo - 1, 1) <= now.getTime();
}

/** The statement's own language: the app's, among the three the file has (en, fr, ht). */
export function statementLang(language: string | null | undefined): 'en' | 'fr' | 'ht' {
  const v = String(language || '').slice(0, 2).toLowerCase();
  return v === 'fr' || v === 'ht' ? v : 'en';
}

/** "November 2026" in the app's language; the raw month if the locale is unknown. */
export function statementMonthLabel(month: string, locale: string): string {
  const [y, mo] = month.split('-').map(Number);
  try {
    return new Date(Date.UTC(y, mo - 1, 1)).toLocaleDateString(locale || 'en', {
      year: 'numeric',
      month: 'long',
      timeZone: 'UTC',
    });
  } catch {
    return month;
  }
}

export class StatementError extends Error {
  code: 'bad_month' | 'bad_format' | 'no_finance' | 'unavailable' | 'failed';
  constructor(code: StatementError['code']) {
    super(code);
    this.code = code;
  }
}

/**
 * A short-lived signed URL for the statement. Validates the month and format
 * before any request, and refuses a URL that is not on the API's own origin.
 */
export async function requestStatementLink(
  month: string,
  format: StatementFormat,
  language: string,
  now: Date = new Date(),
): Promise<string> {
  if (!isValidStatementMonth(month, now)) throw new StatementError('bad_month');
  if (format !== 'pdf' && format !== 'csv') throw new StatementError('bad_format');
  let res: { url?: unknown };
  try {
    res = await backendJson<{ url?: unknown }>('/api/organizer/statements/link', {
      method: 'POST',
      body: JSON.stringify({ month, format, lang: statementLang(language) }),
    });
  } catch (err: any) {
    const code = err?.code;
    if (code === 'no_finance' || err?.status === 403) throw new StatementError('no_finance');
    if (code === 'links_unavailable' || err?.status === 503) throw new StatementError('unavailable');
    if (code === 'bad_month') throw new StatementError('bad_month');
    throw new StatementError('failed');
  }
  const url = typeof res?.url === 'string' ? res.url : '';
  if (!url || !isApiOrigin(url) || !url.includes('/api/organizer/statements/file?t=')) {
    throw new StatementError('failed');
  }
  return url;
}
