// Event page views: the app half of the web's lib/events/views.ts.
//
// pingEventView: one fire-and-forget POST when an event screen opens. The
// server counts one view per viewer per event per day and skips the
// organizer's and the team's own visits, so the app need not dedupe. Viewer
// identity: the signed-in user's ID token when there is one (backendFetch
// attaches it), plus an opaque random device id kept in AsyncStorage (no
// personal data). Every failure is swallowed.
//
// getEventViews: { total, today } for the event's organizer/team.
// getEventInsights: views per day, sources, conversion and the takeaway
// (web lib/events/view-insights.ts) for the organizer's analytics screen.
//
// viewSourceForScreen mirrors the web's lib/events/view-source.ts buckets for
// the app: the screen the viewer came from decides (Search → search, an
// organizer's profile → organizer, feeds → tikem), a link that opened the app
// is a shared link, and tracking params (t / ref / utm_*) win over all.

import AsyncStorage from '@react-native-async-storage/async-storage';
import { backendFetch, backendJson } from './api/backend';

const DEVICE_KEY = '@Tikem:viewerDeviceId';
const DEVICE_ID_PATTERN = /^[A-Za-z0-9_-]{16,64}$/;

let cachedDeviceId: string | null = null;

function randomId(): string {
  const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
  let out = '';
  for (let i = 0; i < 32; i++) out += chars[Math.floor(Math.random() * chars.length)];
  return out;
}

async function deviceId(): Promise<string> {
  if (cachedDeviceId) return cachedDeviceId;
  try {
    const stored = await AsyncStorage.getItem(DEVICE_KEY);
    if (stored && DEVICE_ID_PATTERN.test(stored)) {
      cachedDeviceId = stored;
      return stored;
    }
  } catch {
    // fall through to a fresh id
  }
  const fresh = randomId();
  cachedDeviceId = fresh;
  try {
    await AsyncStorage.setItem(DEVICE_KEY, fresh);
  } catch {
    // an unsaved id still works for this session
  }
  return fresh;
}

export const VIEW_SOURCES = ['share', 'tracking', 'tikem', 'search', 'organizer', 'direct'] as const;
export type ViewSource = (typeof VIEW_SOURCES)[number];

const SEARCH_SCREENS = new Set(['Search']);
const ORGANIZER_SCREENS = new Set(['OrganizerProfile', 'OrgGallery']);
const TIKEM_SCREENS = new Set([
  'Home',
  'Discover',
  'CategoryEvents',
  'Occasion',
  'Favorites',
  'EventDetail',
  'Tickets',
  'Profile',
  'Followers',
]);

/** The bucket for one open of the event screen. Pure. */
export function viewSourceForScreen(
  previousScreen: string | null | undefined,
  opts: { fromLink?: boolean; hasTracking?: boolean } = {},
): ViewSource {
  if (opts.hasTracking) return 'tracking';
  if (opts.fromLink) return 'share';
  const name = String(previousScreen || '');
  if (SEARCH_SCREENS.has(name)) return 'search';
  if (ORGANIZER_SCREENS.has(name)) return 'organizer';
  if (TIKEM_SCREENS.has(name)) return 'tikem';
  return 'direct';
}

/**
 * The screen beneath this one in the stack, looking inside the tab navigator
 * (Main → its focused tab) so Home and Discover are told apart.
 */
export function previousScreenName(state: any, routeKey: string): string | null {
  const routes: any[] = Array.isArray(state?.routes) ? state.routes : [];
  const i = routes.findIndex((r) => r?.key === routeKey);
  const prev = i > 0 ? routes[i - 1] : null;
  if (!prev) return null;
  const nested = prev.state;
  if (nested && Array.isArray(nested.routes)) {
    const focused = nested.routes[typeof nested.index === 'number' ? nested.index : nested.routes.length - 1];
    if (focused?.name) return String(focused.name);
  }
  return prev.name ? String(prev.name) : null;
}

export async function pingEventView(eventId: string, src?: ViewSource): Promise<void> {
  try {
    if (!eventId) return;
    await backendFetch(`/api/events/${encodeURIComponent(eventId)}/view`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceId: await deviceId(), ...(src ? { src } : {}) }),
    });
  } catch {
    // never matters to the viewer
  }
}

export interface EventViews {
  total: number;
  today: number;
}

/** Organizer/team only (the server checks). Null when unavailable. */
export async function getEventViews(eventId: string): Promise<EventViews | null> {
  try {
    const res = await backendJson<EventViews>(`/api/events/${encodeURIComponent(eventId)}/views`);
    return { total: Number(res?.total || 0), today: Number(res?.today || 0) };
  } catch {
    return null;
  }
}

export interface ViewDayPoint {
  day: string;
  views: number;
  unique: number;
}

export type TakeawayKey = 'none' | 'trend_up' | 'trend_down' | 'source_day' | 'best_day';

/** Same shape as the web's ViewInsights (lib/events/view-insights.ts). */
export interface EventInsights {
  timezone: string;
  today: string;
  series: ViewDayPoint[];
  totals: { views: number; unique: number };
  todayViews: number;
  yesterdayViews: number;
  last7: { views: number; unique: number };
  prev7: { views: number; unique: number };
  trendPct: number | null;
  sources: Array<{ source: ViewSource; count: number }>;
  bestDay: ViewDayPoint | null;
  conversion: { tickets: number; visitors: number; rate: number | null };
  saves: number | null;
  newFollowers: number | null;
  takeaway: { key: TakeawayKey; params: Record<string, string | number> };
}

/** Organizer/team only (the server checks). Null when unavailable. */
export async function getEventInsights(eventId: string): Promise<EventInsights | null> {
  try {
    const res = await backendJson<{ insights: EventInsights }>(
      `/api/organizer/events/${encodeURIComponent(eventId)}/insights`
    );
    return res?.insights && Array.isArray(res.insights.series) ? res.insights : null;
  } catch {
    return null;
  }
}
