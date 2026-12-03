/**
 * Short-lived signed links for the app's statement download.
 *
 * WHY: the app has no file-system module in its native build, so it cannot
 * save a fetched file. It asks the server for a link instead
 * (POST /api/organizer/statements/link, finance-view gated with the user's ID
 * token) and opens it in the system browser, which carries none of the app's
 * auth. The URL itself is therefore the credential, and a deliberately weak
 * one, like the wallet pass links (lib/wallet/pass-token.ts):
 *   - it names exactly one org, one user, one month and one format, signed so
 *     none can be edited;
 *   - it expires in minutes;
 *   - the download route re-checks that the user still sees that org's
 *     finances before building the file, so a removed team member's link dies.
 *
 * Pure: the secret is passed in, so Jest can exercise sign/verify.
 */
import crypto from 'node:crypto'
import type { StatementFormat } from './file'

/** How long a minted statement link stays usable. */
export const STATEMENT_LINK_TTL_SECONDS = 10 * 60

/** Minimum length of STATEMENT_LINK_SECRET; a shorter value is treated as unset. */
export const STATEMENT_SECRET_MIN_LENGTH = 32

export interface StatementLinkClaims {
  orgId: string
  userId: string
  month: string
  format: StatementFormat
  lang: 'en' | 'fr' | 'ht'
  /** Expiry, epoch seconds. */
  expiresAt: number
}

interface Payload {
  v: 1
  o: string
  u: string
  m: string
  f: StatementFormat
  l: 'en' | 'fr' | 'ht'
  e: number
}

const FORMATS: readonly string[] = ['csv', 'pdf', 'xlsx']

function b64url(buf: Buffer): string {
  return buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

function fromB64url(value: string): Buffer {
  return Buffer.from(value.replace(/-/g, '+').replace(/_/g, '/'), 'base64')
}

function sign(body: string, secret: Buffer): string {
  return b64url(crypto.createHmac('sha256', secret).update(`tikem-statement-link|${body}`).digest())
}

/**
 * The HMAC key: STATEMENT_LINK_SECRET (>= 32 chars), else a key derived from
 * the Firebase service-account credential (already a server-only secret that
 * must exist for any statement to be built). Null when neither is set: links
 * are then refused, never signed with a guessable key.
 */
export function statementLinkSecret(env: Record<string, string | undefined> = process.env): Buffer | null {
  const explicit = env.STATEMENT_LINK_SECRET?.trim() || ''
  if (explicit.length >= STATEMENT_SECRET_MIN_LENGTH) return Buffer.from(explicit, 'utf8')
  const derivedFrom = env.FIREBASE_SERVICE_ACCOUNT_KEY?.trim()
  if (derivedFrom) return crypto.createHash('sha256').update(`tikem-statement-link|${derivedFrom}`).digest()
  return null
}

export function createStatementToken(
  claims: Omit<StatementLinkClaims, 'expiresAt'>,
  secret: Buffer,
  nowMs: number = Date.now(),
): string {
  if (!secret || secret.length < 16) throw new Error('statement link secret too short')
  const payload: Payload = {
    v: 1,
    o: claims.orgId,
    u: claims.userId,
    m: claims.month,
    f: claims.format,
    l: claims.lang,
    e: Math.floor(nowMs / 1000) + STATEMENT_LINK_TTL_SECONDS,
  }
  const body = b64url(Buffer.from(JSON.stringify(payload), 'utf8'))
  return `${body}.${sign(body, secret)}`
}

export type StatementTokenCheck =
  | { ok: true; claims: StatementLinkClaims }
  | { ok: false; reason: 'malformed' | 'bad_signature' | 'expired' }

export function verifyStatementToken(token: unknown, secret: Buffer | null, nowMs: number = Date.now()): StatementTokenCheck {
  if (!secret || typeof token !== 'string' || token.length > 2048) return { ok: false, reason: 'malformed' }
  const parts = token.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1]) return { ok: false, reason: 'malformed' }
  const [body, sig] = parts
  const want = Buffer.from(sign(body, secret))
  const got = Buffer.from(sig)
  if (want.length !== got.length || !crypto.timingSafeEqual(want, got)) return { ok: false, reason: 'bad_signature' }
  let p: Payload
  try {
    p = JSON.parse(fromB64url(body).toString('utf8'))
  } catch {
    return { ok: false, reason: 'malformed' }
  }
  if (
    !p ||
    p.v !== 1 ||
    typeof p.o !== 'string' || !p.o ||
    typeof p.u !== 'string' || !p.u ||
    typeof p.m !== 'string' || !/^\d{4}-\d{2}$/.test(p.m) ||
    !FORMATS.includes(p.f) ||
    (p.l !== 'en' && p.l !== 'fr' && p.l !== 'ht') ||
    typeof p.e !== 'number'
  ) {
    return { ok: false, reason: 'malformed' }
  }
  if (p.e * 1000 <= nowMs) return { ok: false, reason: 'expired' }
  return { ok: true, claims: { orgId: p.o, userId: p.u, month: p.m, format: p.f, lang: p.l, expiresAt: p.e } }
}
