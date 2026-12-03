import { adminDb } from '@/lib/firebase/admin'
import { getCurrentUser } from '@/lib/auth'
import { notifyNewFollower } from '@/lib/notifications/new-follower'

/**
 * POST { organizerId }: the app follows by writing organizer_follows itself
 * (firestore.rules), then calls this so the organizer hears about it. Only
 * acts on a follow that really exists, made by the caller; once per pair
 * (lib/notifications/new-follower).
 */
export async function POST(request: Request) {
  const user = await getCurrentUser()
  if (!user) return Response.json({ error: 'Unauthorized' }, { status: 401 })
  const { organizerId } = await request.json().catch(() => ({}))
  if (!organizerId || typeof organizerId !== 'string' || organizerId.includes('/') || organizerId.length > 128) {
    return Response.json({ error: 'Organizer ID required' }, { status: 400 })
  }
  // The app's follow docs have generated ids: look the pair up.
  const follow = await adminDb
    .collection('organizer_follows')
    .where('follower_id', '==', user.id)
    .where('organizer_id', '==', organizerId)
    .limit(1)
    .get()
  if (follow.empty) return Response.json({ ok: false, code: 'not_following' }, { status: 409 })
  await notifyNewFollower(organizerId, user.id)
  return Response.json({ ok: true })
}
