/**
 * "X started following you" (lib/notifications/new-follower): once per pair,
 * only to an organizer account, never across a block; in-app + push.
 *
 * @jest-environment node
 */
const mockDocs: Record<string, Record<string, any>> = {}
const mockCreateNotification = jest.fn(async (..._args: any[]) => 'n1')
const mockPush = jest.fn(async (..._args: any[]) => undefined)
const mockBlocked = jest.fn(async (..._args: any[]) => false)

jest.mock('@/lib/firebase/admin', () => ({
  adminDb: {
    collection: (col: string) => ({
      doc: (id: string) => ({
        get: async () => ({ exists: mockDocs[col]?.[id] !== undefined, data: () => mockDocs[col]?.[id] }),
        create: async (data: any) => {
          mockDocs[col] = mockDocs[col] || {}
          if (mockDocs[col][id] !== undefined) throw new Error('ALREADY_EXISTS')
          mockDocs[col][id] = data
        },
      }),
    }),
  },
}))
jest.mock('@/lib/notifications/helpers', () => ({ createNotification: (...a: any[]) => mockCreateNotification(...a) }))
jest.mock('@/lib/notification-triggers', () => ({ sendPushNotification: (...a: any[]) => mockPush(...a) }))
jest.mock('@/lib/moderation/blocks', () => ({ isBlockedByAny: (...a: any[]) => mockBlocked(...a) }))
jest.mock('@/lib/notifications/policy', () => ({ decideSend: () => ({ send: true, reason: 'ok' }) }))

import { notifyNewFollower } from '@/lib/notifications/new-follower'

beforeEach(() => {
  for (const k of Object.keys(mockDocs)) delete mockDocs[k]
  mockCreateNotification.mockClear()
  mockPush.mockClear()
  mockBlocked.mockReset()
  mockBlocked.mockResolvedValue(false)
  mockDocs.users = {
    org1: { role: 'organizer', language: 'ht' },
    plain: { role: 'attendee' },
    fan: { full_name: 'Rose Marie' },
  }
})

describe('notifyNewFollower', () => {
  it('tells the organizer once, in their language, in-app and by push', async () => {
    await notifyNewFollower('org1', 'fan')
    await notifyNewFollower('org1', 'fan')
    expect(mockCreateNotification).toHaveBeenCalledTimes(1)
    const [to, type, title, body, url, meta] = mockCreateNotification.mock.calls[0]
    expect([to, type, title, body, url]).toEqual(['org1', 'new_follower', 'Nouvo abòne', 'Rose Marie kòmanse swiv ou.', '/profile/organizer/fan'])
    expect(meta).toEqual(expect.objectContaining({ actorId: 'fan' }))
    expect(mockPush).toHaveBeenCalledTimes(1)
  })

  it('never notifies an account that is not an organizer', async () => {
    await notifyNewFollower('plain', 'fan')
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('never notifies across a block', async () => {
    mockBlocked.mockResolvedValue(true)
    await notifyNewFollower('org1', 'fan')
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })

  it('ignores a self-follow', async () => {
    await notifyNewFollower('org1', 'org1')
    expect(mockCreateNotification).not.toHaveBeenCalled()
  })
})
