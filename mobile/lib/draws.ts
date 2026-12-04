/**
 * Draws and bonus entries, app side.
 * Spec: docs/specs/draws-and-bonus-entries.md.
 *
 * The pure helpers MIRROR lib/draws/rules.ts (same names, same behaviour; a
 * parity test keeps them equal). The API calls go to:
 *   POST /api/events/:id/attend-request/confirm        a winner confirms
 *   POST /api/organizer/events/:id/requests            { action: 'draw' | 'close_draw' }
 */

import { backendJson } from './api/backend';
import type { OwnAttendRequest } from './attendRequests';

export const BONUS_ENTRIES_MAX = 5;
export const DRAW_CONFIRM_HOURS_MIN = 2;
export const DRAW_CONFIRM_HOURS_MAX = 6;
export const DRAW_CONFIRM_HOURS_DEFAULT = 3;
export const DRAW_CONFIRM_HOURS_OPTIONS = [2, 3, 4, 6] as const;
/** The query parameter that carries a personal link's code. */
export const DRAW_REF_PARAM = 'draw';

type DrawEventLike = {
  requires_approval?: unknown;
  selection_mode?: unknown;
  draw_confirm_hours?: unknown;
} | null | undefined;

/** Is this event's approval list filled by a draw? */
export function isDrawEvent(event: DrawEventLike): boolean {
  return event?.requires_approval === true && event?.selection_mode === 'draw';
}

/** The winners' window in whole hours, clamped to 2..6 (default 3). */
export function drawConfirmHours(event: DrawEventLike): number {
  const n = Math.floor(Number(event?.draw_confirm_hours));
  if (!Number.isFinite(n)) return DRAW_CONFIRM_HOURS_DEFAULT;
  return Math.min(DRAW_CONFIRM_HOURS_MAX, Math.max(DRAW_CONFIRM_HOURS_MIN, n));
}

/** A code as a guest might type or paste it. Null when it cannot be one. */
export function normalizeRefCode(raw: unknown): string | null {
  const code = String(raw ?? '').trim().toUpperCase();
  return /^[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{8}$/.test(code) ? code : null;
}

/** What GET /api/events/:id/attend-request says about the draw. */
export interface DrawInfo {
  open: boolean;
  closesAt: string | null;
  confirmHours: number;
  bonusMax: number;
  entrants: number | null;
}

/** The host's panel numbers (GET /api/organizer/events/:id/requests). */
export interface DrawSummary {
  entrants: number;
  pending: number;
  totalEntries: number;
  selected: number;
  confirmed: number;
  expired: number;
  notSelected: number;
  seatsAvailable: number | null;
  confirmHours: number;
  closed: boolean;
}

/** The web link a friend opens to enter with this entrant's bonus. */
export function drawShareUrl(baseUrl: string, eventId: string, code: string): string {
  return `${baseUrl.replace(/\/$/, '')}/events/${encodeURIComponent(eventId)}?${DRAW_REF_PARAM}=${code}`;
}

export function confirmDrawPick(eventId: string): Promise<{ ok: true; request: OwnAttendRequest }> {
  return backendJson(`/api/events/${encodeURIComponent(eventId)}/attend-request/confirm`, { method: 'POST' });
}

const orgPath = (eventId: string) => `/api/organizer/events/${encodeURIComponent(eventId)}/requests`;

export function runEventDraw(eventId: string, count?: number): Promise<{ ok: true; picked: number; confirmBy: string }> {
  return backendJson(orgPath(eventId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'draw', ...(count ? { count } : {}) }),
  });
}

export function closeEventDraw(eventId: string): Promise<{ ok: true; notSelected: number }> {
  return backendJson(orgPath(eventId), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'close_draw' }),
  });
}
