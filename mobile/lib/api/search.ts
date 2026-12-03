// Organizer search on the website (GET /api/search/organizers, web
// lib/search/organizers-server; ported from Tikra df499750). Public, so no
// sign-in; never throws (an empty result on failure, the on-phone matches
// still show).

import { backendFetch } from './backend';

/** An organizer the query names (web lib/search/organizers OrganizerHit). */
export interface ServerOrganizerHit {
  id: string;
  name: string;
  avatar: string | null;
  kind: 'person' | 'org';
  /** Upcoming events (a series once), as their profile lists them. */
  upcoming_count: number;
  verified: boolean;
  href: string;
}

export interface ServerOrganizerSearch {
  organizers: ServerOrganizerHit[];
  /** Organizers whose upcoming events belong with the event results. */
  merge: string[];
}

const EMPTY: ServerOrganizerSearch = { organizers: [], merge: [] };

const organizerHit = (o: any): ServerOrganizerHit | null =>
  o && typeof o.id === 'string' && o.id && typeof o.name === 'string' && o.name
    ? {
        id: o.id,
        name: o.name,
        avatar: typeof o.avatar === 'string' && o.avatar.startsWith('https://') ? o.avatar : null,
        kind: o.kind === 'person' ? 'person' : 'org',
        upcoming_count: Number(o.upcoming_count) > 0 ? Math.floor(Number(o.upcoming_count)) : 0,
        verified: o.verified === true,
        href: typeof o.href === 'string' ? o.href : '',
      }
    : null;

export async function searchOrganizersServer(q: string): Promise<ServerOrganizerSearch> {
  const trimmed = q.trim();
  if (trimmed.length < 2) return EMPTY;
  try {
    const res = await backendFetch(`/api/search/organizers?q=${encodeURIComponent(trimmed)}`, { method: 'GET' });
    if (!res.ok) return EMPTY;
    const d: any = await res.json();
    return {
      organizers: Array.isArray(d?.organizers)
        ? d.organizers.map(organizerHit).filter((o: ServerOrganizerHit | null): o is ServerOrganizerHit => !!o)
        : [],
      merge: Array.isArray(d?.merge) ? d.merge.filter((x: unknown) => typeof x === 'string') : [],
    };
  } catch {
    return EMPTY;
  }
}
