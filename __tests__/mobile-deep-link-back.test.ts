/**
 * TestFlight 2026-09-23: an event link opened from WhatsApp launched the app
 * straight onto EventDetail with nothing beneath it, so back did nothing.
 */
import { goBackOrHome } from '../mobile/lib/goBackOrHome'
import { LINKING_CONFIG } from '../mobile/navigation/linkingConfig'

function fakeNav(canGoBack: boolean, routeNames: string[]) {
  return {
    canGoBack: jest.fn(() => canGoBack),
    goBack: jest.fn(),
    reset: jest.fn(),
    getState: jest.fn(() => ({ routeNames })),
  }
}

describe('goBackOrHome', () => {
  it('goes back when there is history', () => {
    const nav = fakeNav(true, ['Main', 'EventDetail'])
    goBackOrHome(nav)
    expect(nav.goBack).toHaveBeenCalled()
    expect(nav.reset).not.toHaveBeenCalled()
  })

  it('resets to the home tabs when the deep-linked screen is alone', () => {
    const nav = fakeNav(false, ['Main', 'EventDetail'])
    goBackOrHome(nav)
    expect(nav.goBack).not.toHaveBeenCalled()
    expect(nav.reset).toHaveBeenCalledWith({ index: 0, routes: [{ name: 'Main' }] })
  })

  it('falls back to Auth when signed out', () => {
    const nav = fakeNav(false, ['Auth', 'InviteRedeem'])
    goBackOrHome(nav)
    expect(nav.reset).toHaveBeenCalledWith({ index: 0, routes: [{ name: 'Auth' }] })
  })
})

describe('linking config', () => {
  it('seeds Main beneath deep-linked screens', () => {
    expect(LINKING_CONFIG.initialRouteName).toBe('Main')
  })

  // React Navigation v7 ships ESM-only, which this Jest setup cannot load, so
  // getStateFromPath(path, LINKING_CONFIG) was checked with plain node instead:
  // every configured path yields [Main, <screen>] (previously [<screen>]).
  it('keeps the deep-linkable paths mapped', () => {
    expect(LINKING_CONFIG.screens).toEqual({
      InviteRedeem: 'invite',
      InviteLink: 'i/:code',
      OrganizerProfile: 'profile/organizer/:organizerId',
      Notifications: 'notifications',
      Settings: 'settings',
      TicketDetail: 'tickets/:ticketId',
      EventDetail: 'events/:eventId',
      // Occasion pages: tikem://occasions/<key> and https://www.tikem.co/occasions/<key>.
      Occasion: 'occasions/:key',
      EventFeedback: 'events/:eventId/feedback',
      CategoryEvents: 'national-day/:nationalDay',
      Connections: 'connections',
      // Push notification targets (lib/pushNotifications maps relative URLs to tikem://).
      EventTickets: 'tickets/event/:eventId',
      EventAttendees: 'organizer/events/:eventId/attendees',
      // Attendee ↔ organizer messages: the organizer's alert push and the
      // attendee's reply push (deepLink tikem://messages/<id>).
      OrganizerMessages: 'organizer/events/:eventId/messages',
      MessageThread: 'messages/:threadId',
      Messages: 'messages',
      // Approval lists: the organizer's 'New request' push opens the Requests screen.
      EventRequests: 'organizer/events/:eventId/requests',
      OrganizerEventManagement: 'organizer/events/:eventId',
      OrganizerEventRecap: 'organizer/events/:eventId/recap',
      EventAnalytics: 'organizer/events/:eventId/analytics',
      OrganizerEarningsHub: 'organizer/payouts',
      OrganizerPayoutSettings: 'organizer/settings/payouts',
      Main: { screens: { Discover: 'discover' } },
    })
  })
})
