import { adminDb } from '@/lib/firebase/admin'
// In-app writes come from helpers; push from notification-triggers. The two
// modules share function names (notifications architecture): helpers'
// createNotification never pushes, so the push is sent explicitly below.
import { createNotification } from '@/lib/notifications/helpers'
import { decideSend } from '@/lib/notifications/policy'
import { isBlockedByAny } from '@/lib/moderation/blocks'
import { langOf } from '@/lib/invites/copy'

/**
 * "X started following you" for an organizer (tester feedback 2026-12-03: "it
 * would be nice to get a notification when we get a new follower").
 *
 * Once per follower and organizer, ever: follow_notices/{followerId}_{organizerId}
 * is created first (create() fails if it exists), so unfollowing and
 * following again, a double tap, or the app and the site both reporting the
 * same follow never notify twice. Never across a block, never to an account
 * that is not an organizer. Best effort: a failure here never fails the follow.
 */
export async function notifyNewFollower(organizerId: string, followerId: string): Promise<void> {
  if (!organizerId || !followerId || organizerId === followerId) return
  try {
    // Only an organizer account hears about followers: a follow aimed at any
    // other uid must not become a way to message that person.
    const organizer = await loadDoc('users', organizerId)
    if (!isOrganizerAccount(organizer)) return
    // Never a channel around a block.
    if (await isBlockedByAny(organizerId, [followerId])) return

    try {
      await adminDb.collection('follow_notices').doc(`${followerId}_${organizerId}`).create({
        follower_id: followerId,
        organizer_id: organizerId,
        created_at: new Date(),
      })
    } catch {
      return // already told
    }

    const lang = langOf(organizer)
    const name = (await followerName(followerId)) || SOMEONE[lang]
    const title = TITLE[lang]
    const body = BODY[lang](name)
    const url = `/profile/organizer/${encodeURIComponent(followerId)}`
    const metadata = { actorId: followerId, kind: 'new_follower' }
    await createNotification(organizerId, 'new_follower', title, body, url, metadata)
    // Discretionary: an organizer-side nudge, so quiet hours and the
    // organizer's milestone switch apply (lib/notifications/policy).
    if (decideSend({ user: organizer, category: 'organizer_milestone' }).send) {
      const { sendPushNotification } = await import('@/lib/notification-triggers')
      await sendPushNotification(organizerId, title, body, url, { type: 'new_follower', ...metadata })
    }
  } catch (err: any) {
    console.error('[new-follower] notice failed', err?.message || err)
  }
}

const TITLE = { en: 'New follower', fr: 'Nouvel abonné', ht: 'Nouvo abòne' } as const
const SOMEONE = { en: 'Someone', fr: 'Quelqu’un', ht: 'Yon moun' } as const
const BODY = {
  en: (n: string) => `${n} started following you.`,
  fr: (n: string) => `${n} vous suit désormais.`,
  ht: (n: string) => `${n} kòmanse swiv ou.`,
} as const

/** An account that hosts: the organizer or admin role. */
export function isOrganizerAccount(user: Record<string, any> | null): boolean {
  const role = String(user?.role || '')
  return role === 'organizer' || role === 'admin' || role === 'super_admin'
}

async function loadDoc(col: string, id: string): Promise<Record<string, any> | null> {
  const snap = await adminDb.collection(col).doc(id).get()
  return snap.exists ? ((snap.data() as Record<string, any>) ?? {}) : null
}

/** The follower's public name (public_profiles first, the account doc second). */
async function followerName(uid: string): Promise<string> {
  const pub = await loadDoc('public_profiles', uid).catch(() => null)
  const fromPublic = String(pub?.full_name || pub?.display_name || pub?.name || '').trim()
  if (fromPublic) return fromPublic
  const u = await loadDoc('users', uid).catch(() => null)
  return String(u?.full_name || u?.display_name || u?.name || '').trim()
}
