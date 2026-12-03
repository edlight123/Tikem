/**
 * The app's view-source buckets (mobile/lib/eventViews.ts) must stay the web's
 * (lib/events/view-source.ts): the server keeps only names it knows.
 */
jest.mock('@react-native-async-storage/async-storage', () => ({
  getItem: jest.fn(async () => null),
  setItem: jest.fn(async () => undefined),
}), { virtual: true })
jest.mock('../mobile/config/firebase', () => ({ auth: { currentUser: null } }), { virtual: true })
jest.mock('../mobile/lib/api/backend', () => ({ backendJson: jest.fn() }))

import { VIEW_SOURCES as WEB_SOURCES } from '@/lib/events/view-source'
import { VIEW_SOURCES, previousScreenName, viewSourceForScreen } from '../mobile/lib/eventViews'

describe('mobile view sources', () => {
  it('uses the same bucket names as the server', () => {
    expect([...VIEW_SOURCES]).toEqual([...WEB_SOURCES])
  })

  it('maps the previous screen', () => {
    expect(viewSourceForScreen('Search')).toBe('search')
    expect(viewSourceForScreen('OrganizerProfile')).toBe('organizer')
    expect(viewSourceForScreen('Home')).toBe('tikem')
    expect(viewSourceForScreen('Discover')).toBe('tikem')
    expect(viewSourceForScreen('Notifications')).toBe('direct')
    expect(viewSourceForScreen(null)).toBe('direct')
  })

  it('a link that opened the app is a share; tracking params win', () => {
    expect(viewSourceForScreen('Home', { fromLink: true })).toBe('share')
    expect(viewSourceForScreen('Home', { fromLink: true, hasTracking: true })).toBe('tracking')
  })

  it('looks inside the tab navigator for the focused tab', () => {
    const state = {
      routes: [
        { key: 'main', name: 'Main', state: { index: 1, routes: [{ name: 'Home' }, { name: 'Discover' }] } },
        { key: 'ev', name: 'EventDetail' },
      ],
    }
    expect(previousScreenName(state, 'ev')).toBe('Discover')
    expect(previousScreenName({ routes: [{ key: 's', name: 'Search' }, { key: 'ev', name: 'EventDetail' }] }, 'ev')).toBe('Search')
    expect(previousScreenName({ routes: [{ key: 'ev', name: 'EventDetail' }] }, 'ev')).toBeNull()
    expect(previousScreenName(undefined, 'ev')).toBeNull()
  })
})
