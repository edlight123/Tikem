// Deep-link / universal-link route map for the root stack.
//
// Keep in sync with the web AASA paths (app/api/well-known/aasa/route.ts) and
// the Android intent filters in app.json.
//
// `initialRouteName: 'Main'` is load-bearing. Without it, a cold-start link
// (e.g. an event link tapped in WhatsApp) builds a root stack of exactly one
// route — [EventDetail] — so there is nothing underneath: the in-screen back
// chevron's goBack() is a no-op and the iOS edge swipe has nowhere to go
// (tester report, TestFlight 2026-09-23). With it, React Navigation seeds the
// stack as [Main, EventDetail], so back lands on the home tabs.
//
// Signed out (guest browsing, 2026-11-23) the stack has `Main` too, so an
// event, organizer or occasion link opens that screen for a guest. A link to
// something that needs an account (a ticket, messages, an organizer page) is
// a SignInGate there (navigation/guestRoutes): the sign-in sheet opens, and
// the app carries on to the linked screen once signed in.
export const LINKING_CONFIG = {
  initialRouteName: 'Main',
  screens: {
    InviteRedeem: 'invite',
    // A friend's personal invite link (web app/i/[code]). /i/* is in the AASA
    // and the Android intent filters, so with the app installed the https link
    // opens here (AppNavigator saves the code); otherwise the web page sets
    // the attribution cookie.
    InviteLink: 'i/:code',
    // "X joined Tikèm from your invite" push (url /profile/organizer/{uid}).
    OrganizerProfile: 'profile/organizer/:organizerId',
    Notifications: 'notifications',
    // Profile > gear: every preference (tikem://settings).
    Settings: 'settings',
    // Friend request / accepted pushes (lib/social/friend-push): url
    // /connections?initialTab=requests; the query lands in params.initialTab.
    Connections: 'connections',
    TicketDetail: 'tickets/:ticketId',
    EventDetail: 'events/:eventId',
    // An occasion's page (Kanaval, Fèt Manman…): the same path as the website's
    // /occasions/<key>, so tikem://occasions/kanaval and the https link (AASA,
    // Android intent filters) both land here.
    Occasion: 'occasions/:key',
    // Push-notification targets (server-side `url`s, mapped to tikem://<path> in
    // lib/pushNotifications.ts). Without a route here a tap opened the app and
    // went nowhere. App scheme only, like national-day below.
    // Purchase / reminder pushes: the buyer's passes for one event.
    EventTickets: 'tickets/event/:eventId',
    // Organizer sale pushes.
    EventAttendees: 'organizer/events/:eventId/attendees',
    // "An attendee wrote" pushes (url /organizer/events/<id>/messages?thread=<id>;
    // the query string lands in params.thread and opens that conversation).
    OrganizerMessages: 'organizer/events/:eventId/messages',
    // "The organizer replied" pushes carry deepLink tikem://messages/<threadId>.
    // App scheme only: the web twin is /profile?thread=<id>#messages, and
    // /messages is not in the AASA or the Android intent filters.
    MessageThread: 'messages/:threadId',
    // Morning-after pushes (lib/postEvent): "how was it?" and the recap.
    EventFeedback: 'events/:eventId/feedback',
    OrganizerEventRecap: 'organizer/events/:eventId/recap',
    // The daily views summary push (url /organizer/events/<id>/analytics).
    EventAnalytics: 'organizer/events/:eventId/analytics',
    Messages: 'messages',
    // New approval-list request pushes (lib/notifications/attend-requests).
    EventRequests: 'organizer/events/:eventId/requests',
    OrganizerEventManagement: 'organizer/events/:eventId',
    // Withdrawal outcome pushes.
    OrganizerEarningsHub: 'organizer/payouts',
    // Payout-verification / payout-health pushes.
    OrganizerPayoutSettings: 'organizer/settings/payouts',
    // City-discovery pushes. Discover is a tab of the attendee navigator; in
    // organizer/staff mode the tab does not exist and the link lands on Main.
    Main: {
      screens: {
        Discover: 'discover',
      },
    },
    // The national-day push's deepLink (tikem://national-day/vertieres) opens
    // the day's themed event list. App scheme only: there is no such web path,
    // so it is not in the AASA or the Android intent filters.
    CategoryEvents: 'national-day/:nationalDay',
  },
};

export const WEB_LINK_PREFIXES = ['tikem://', 'https://tikem.co', 'https://www.tikem.co'];

/** Hosts whose https links are ours (see WEB_LINK_PREFIXES). */
const OWN_LINK_HOSTS = ['tikem.co', 'www.tikem.co'];

/** A root-stack screen to open, as navigation.navigate(name, params) takes it. */
export interface LinkRoute {
  name: string;
  params?: Record<string, any>;
}

/** A nested navigator state as navigate() params ({ screen, params }), recursively. */
function nestedParams(route: any): Record<string, any> | undefined {
  const child = route?.state?.routes?.[route.state.routes.length - 1];
  if (!child) return route?.params;
  return { ...(route.params || {}), screen: child.name, params: nestedParams(child) };
}

/**
 * The screen a link opens, resolved against LINKING_CONFIG in JS: a web path
 * ('/organizer/events/x/attendees'), a tikem:// link, or an https link on one
 * of our hosts. Null for anything else, or a path the app has no screen for.
 *
 * Notification taps navigate with this directly instead of handing the link
 * to the OS (Linking.openURL) and waiting for it to come back as a 'url'
 * event: that round trip was unreliable on Android, and the in-app list used
 * to ignore the link altogether and open the event page.
 */
export function routeForLink(raw: string | null | undefined): LinkRoute | null {
  const url = String(raw || '').trim();
  if (!url) return null;
  let path: string | null = null;
  if (url.startsWith('/')) path = url;
  else if (url.toLowerCase().startsWith('tikem://')) path = '/' + url.slice('tikem://'.length);
  else if (/^https?:\/\//i.test(url)) {
    try {
      const u = new URL(url);
      if (!OWN_LINK_HOSTS.includes(u.host.toLowerCase())) return null;
      path = `${u.pathname}${u.search}`;
    } catch {
      return null;
    }
  }
  if (!path) return null;
  // Lazy: keeps this module importable where React Navigation is not loaded (tests).
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const { getStateFromPath } = require('@react-navigation/native');
  let state: any;
  try {
    state = getStateFromPath(path.replace(/^\/+/, ''), LINKING_CONFIG as any);
  } catch {
    return null;
  }
  const leaf = state?.routes?.[state.routes.length - 1];
  if (!leaf?.name) return null;
  // A path that only reaches the home tabs (e.g. '/') opens nothing specific.
  if (leaf.name === 'Main' && !leaf.state) return null;
  return { name: leaf.name, params: nestedParams(leaf) };
}
