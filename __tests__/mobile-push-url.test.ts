/**
 * Notification taps route through notificationDataUrl and mark their inbox
 * item read via notificationMatchesPush (mobile/lib/pushUrl). Ported from Tikra.
 */
import { notificationDataUrl, notificationMatchesPush } from '../mobile/lib/pushUrl'

describe('notificationDataUrl', () => {
  it('prefers deepLink over url', () => {
    expect(notificationDataUrl({ deepLink: 'tikem://messages/t1', url: '/profile' })).toBe('tikem://messages/t1')
  })
  it('turns a bare path into the app scheme', () => {
    expect(notificationDataUrl({ url: '/tickets/event/e1' })).toBe('tikem://tickets/event/e1')
    expect(notificationDataUrl({ url: 'notifications' })).toBe('tikem://notifications')
  })
  it('keeps https links as they are', () => {
    expect(notificationDataUrl({ url: 'https://www.tikem.co/events/e1' })).toBe('https://www.tikem.co/events/e1')
  })
  it('falls back to url when deepLink is blank', () => {
    expect(notificationDataUrl({ deepLink: '  ', url: '/events/e1' })).toBe('tikem://events/e1')
  })
  it('returns null for payloads without a link', () => {
    expect(notificationDataUrl(undefined)).toBeNull()
    expect(notificationDataUrl(null)).toBeNull()
    expect(notificationDataUrl({})).toBeNull()
    expect(notificationDataUrl({ url: 42 })).toBeNull()
    expect(notificationDataUrl('tikem://x')).toBeNull()
  })
})

describe('notificationMatchesPush (tapped push marks its inbox item read)', () => {
  it('matches the inbox item with the same link', () => {
    expect(notificationMatchesPush({ actionUrl: '/tickets/event/e1' }, { url: '/tickets/event/e1', type: 'ticket_purchased' })).toBe(true)
  })
  it('ignores query, trailing slash, scheme and host differences', () => {
    expect(notificationMatchesPush({ actionUrl: '/connections?initialTab=requests' }, { url: '/connections/' })).toBe(true)
    expect(notificationMatchesPush({ actionUrl: 'https://www.tikem.co/events/x' }, { url: '/events/x' })).toBe(true)
    expect(notificationMatchesPush({ actionUrl: 'tikem://events/x' }, { url: '/events/x' })).toBe(true)
  })
  it('matches a message thread by id even when the links differ', () => {
    expect(notificationMatchesPush({ actionUrl: '/messages/t1', metadata: { messageId: 't1' } }, { url: '/organizer/messages/t1', messageId: 't1' })).toBe(true)
  })
  it('does not match other links, a bare "/" or missing data', () => {
    expect(notificationMatchesPush({ actionUrl: '/tickets/event/e2' }, { url: '/tickets/event/e1' })).toBe(false)
    expect(notificationMatchesPush({ actionUrl: '/' }, { url: '/' })).toBe(false)
    expect(notificationMatchesPush({}, { url: '/x' })).toBe(false)
    expect(notificationMatchesPush(null, { url: '/x' })).toBe(false)
    expect(notificationMatchesPush({ actionUrl: '/x' }, null)).toBe(false)
  })
})
