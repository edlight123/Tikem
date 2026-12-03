/**
 * Organizer search, the pure part (ported from Tikra df499750, where searching
 * an organization's name found nothing: search covered events only).
 *
 * Who is an organizer here: an account with users/{uid}.role 'organizer',
 * named by its brand in public_profiles/{uid} (lib/profile/org-brand), else
 * the users copy. (organizationRow is kept for parity with Tikra's stand-alone
 * organizations; Tikèm has none yet, so the index does not read any.)
 *
 * Left out: hidden_from_search (review and demo accounts, lib/search/
 * hidden-accounts), banned, suspended, deactivated or deleted accounts, and a
 * personal (no organization name) profile set to private.
 *
 * Matching folds case and accents (lib/search/tokens fold) and ranks:
 *   0 the whole name, 1 the name starts with the query, 2 every query word
 *   starts a word of the name, organization name, full name or handle.
 * Within a rank, more upcoming events first (the caller fills the counts).
 */
import { fold, queryTokens, words } from '@/lib/search/tokens'

export type OrganizerKind = 'person' | 'org'

/** One searchable organizer, as kept in the cached index (JSON-safe, small). */
export interface OrganizerIndexRow {
  id: string
  /** The name shown: brand first. */
  name: string
  /** Other names it goes by (full name, organization name, handle). */
  alt: string[]
  logo: string | null
  kind: OrganizerKind
  verified: boolean
}

/** What search returns for one organizer. */
export interface OrganizerHit {
  id: string
  name: string
  avatar: string | null
  kind: OrganizerKind
  /** Upcoming, publicly listed events (a series once), as their profile counts them. */
  upcoming_count: number
  verified: boolean
  href: string
}

type Doc = Record<string, any> | null | undefined

const str = (v: unknown): string => (typeof v === 'string' ? v.trim() : '')
const lower = (v: unknown): string => str(v).toLowerCase()

/**
 * An account no search may offer: flagged hidden, banned (the fields
 * lib/moderation/banned-account reads), suspended, deactivated or deleted.
 */
export function accountExcluded(u: Doc): boolean {
  if (!u) return false
  if (u.hidden_from_search === true) return true
  if (u.banned === true || u.deleted === true || u.account_deleted === true || u.is_deleted === true) return true
  if (str(u.deleted_at)) return true
  const status = lower(u.status)
  const account = lower(u.account_status)
  return ['banned', 'suspended', 'deleted', 'deactivated', 'closed'].some((s) => status === s || account === s)
}

export function profileHref(id: string): string {
  return `/profile/organizer/${encodeURIComponent(id)}`
}

const httpsOrNull = (v: unknown): string | null => {
  const s = str(v)
  return s.startsWith('https://') ? s : null
}

/**
 * The index row for an organizer account (users role 'organizer'), or null
 * when it may not be offered. `pub` is its public_profiles doc (the brand).
 */
export function accountRow(id: string, user: Doc, pub: Doc, opts: { communityId?: string; communityName?: string } = {}): OrganizerIndexRow | null {
  if (!id || !user || accountExcluded(user) || (pub && pub.hidden_from_search === true)) return null
  const community = !!opts.communityId && id === opts.communityId
  const orgName = community ? str(opts.communityName) || str(pub?.organization_name) : str(pub?.organization_name) || str(user.organization_name)
  const fullName = str(pub?.full_name) || str(user.full_name)
  const name = orgName || fullName
  if (!name) return null
  const kind: OrganizerKind = orgName ? 'org' : 'person'
  // A personal page set to private is not listed; an organization's page is public by nature.
  if (kind === 'person' && lower(user.privacy?.profile_visibility) === 'private') return null
  const handle = str(pub?.username) || str(user.username)
  return {
    id,
    name,
    alt: [fullName, handle].filter((n) => n && n !== name),
    logo: httpsOrNull(pub?.organization_logo) || httpsOrNull(user.organization_logo) || httpsOrNull(pub?.photo_url) || httpsOrNull(user.photo_url),
    kind,
    verified: pub?.is_verified === true || user.is_verified === true,
  }
}

/** The index row for a stand-alone organization (organizers/{tkorg_…}), or null. `owner` is its owner's users doc. */
export function organizationRow(id: string, org: Doc, pub: Doc, owner: Doc): OrganizerIndexRow | null {
  if (!id || !org || org.kind !== 'organization') return null
  if (lower(org.status) === 'closed' || org.account_deleted === true || accountExcluded(org)) return null
  if (pub && pub.hidden_from_search === true) return null
  if (owner && accountExcluded(owner)) return null
  const name = str(pub?.organization_name) || str(org.organization_name) || str(pub?.full_name)
  if (!name) return null
  const handle = str(pub?.username)
  return {
    id,
    name,
    alt: handle && handle !== name ? [handle] : [],
    logo: httpsOrNull(pub?.organization_logo) || httpsOrNull(org.organization_logo) || httpsOrNull(pub?.photo_url),
    kind: 'org',
    verified: pub?.is_verified === true || org.is_verified === true,
  }
}

const squash = (s: string) => s.replace(/ /g, '')

/** Match rank of a row for the query: 0 whole name, 1 name prefix, 2 every word, -1 none. */
export function matchOrganizer(row: OrganizerIndexRow, q: string): number {
  const fq = fold(q)
  const tokens = queryTokens(q)
  if (!fq || !tokens.length) return -1
  const names = [row.name, ...(row.alt || [])].map(fold).filter(Boolean)
  // "kompanight" and "@kompanight" are the whole name too.
  if (names.some((n) => n === fq || squash(n) === squash(fq))) return 0
  if (names.some((n) => n.startsWith(fq) || squash(n).startsWith(squash(fq)))) return 1
  const ws = names.flatMap((n) => words(n))
  return tokens.every((t) => ws.some((w) => w.startsWith(t))) ? 2 : -1
}

/** Matching rows, best first by rank, then verified, then name (counts are added after). */
export function matchOrganizers(rows: readonly OrganizerIndexRow[], q: string): Array<{ row: OrganizerIndexRow; rank: number }> {
  const out: Array<{ row: OrganizerIndexRow; rank: number }> = []
  for (const row of rows) {
    const rank = matchOrganizer(row, q)
    if (rank >= 0) out.push({ row, rank })
  }
  return out.sort((a, b) => a.rank - b.rank || Number(b.row.verified) - Number(a.row.verified) || a.row.name.localeCompare(b.row.name))
}

/** Final order: rank, then more upcoming events, then verified, then name. */
export function rankOrganizerHits(list: Array<{ hit: OrganizerHit; rank: number }>): Array<{ hit: OrganizerHit; rank: number }> {
  return [...list].sort(
    (a, b) =>
      a.rank - b.rank ||
      b.hit.upcoming_count - a.hit.upcoming_count ||
      Number(b.hit.verified) - Number(a.hit.verified) ||
      a.hit.name.localeCompare(b.hit.name)
  )
}

/**
 * Whose upcoming events join the event results: the strong matches (the
 * whole name or its start) with events, at most `max`; else, when only one
 * organizer matched at all, that one.
 */
export function organizersToMerge(list: Array<{ hit: OrganizerHit; rank: number }>, max = 3): string[] {
  const strong = list.filter((x) => x.rank <= 1 && x.hit.upcoming_count > 0).slice(0, max)
  if (strong.length) return strong.map((x) => x.hit.id)
  return list.length === 1 && list[0].hit.upcoming_count > 0 ? [list[0].hit.id] : []
}

const startMs = (e: Record<string, any>): number => {
  const t = Date.parse(String(e?.start_datetime || ''))
  return Number.isFinite(t) ? t : Number.MAX_SAFE_INTEGER
}

/** The search's own matches, then the organizers' events it lacks, one list by start (no duplicates). */
export function mergeEventDocs<T extends { id?: unknown; start_datetime?: unknown }>(primary: readonly T[], extra: readonly T[]): T[] {
  const seen = new Set<string>()
  const out: T[] = []
  for (const e of [...primary, ...extra]) {
    const id = String(e?.id || '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    out.push(e)
  }
  return out.sort((a, b) => startMs(a as any) - startMs(b as any))
}
