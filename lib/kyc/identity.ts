/**
 * THE identity (KYC) definition. Server-only.
 *
 * Payouts (lib/firestore/payout.ts, payout-profiles.ts), the paid-publish gate
 * (lib/events/publish-gate.ts) and anything else that asks "has this person
 * proved who they are?" must ask here, so there is exactly one answer.
 *
 * VERIFIED THROUGH STRIPE (owner, 2026-12-03): an organizer whose Stripe
 * Connect account Stripe has fully verified (details submitted, charges AND
 * payouts enabled, nothing currently or past due: stripeAccountStatus.state
 * 'verified', written only by the account.updated webhook) is identity-
 * verified with no Tikra ID or selfie. Stripe's KYC is the identity check, as
 * on Eventbrite and Partiful. It does NOT override a Tikra decision against
 * the person (stripeBlocked): a rejected identity request, or an admin's
 * un-verify (request.revocation / verification_revoked). A plain
 * `is_verified: false` does not block it: new accounts are created with it.
 *
 * Otherwise an organizer is identity-verified when, and only when:
 *  - their verification_requests record is `approved` — the record an admin
 *    approves through /api/admin/review-verification, which only accepts a
 *    request that was submitted with stored ID + selfie paths; AND
 *  - neither users/{uid} nor organizers/{uid} carries an explicit
 *    `is_verified: false`. Approval sets both flags true; an admin removing
 *    verification sets them false, so a stale `approved` record left behind
 *    by any older path can never keep payouts active after an un-verify.
 *
 * The flags alone NEVER verify anyone. Older admin overrides
 * (/api/admin/verify-organizer before it was locked) and the deleted
 * /api/organizer/submit-identity-verification stub could set flags or an
 * `organizers/{uid}/verificationDocuments/identity` doc without any reviewed
 * documents; neither is consulted here.
 */
import { adminDb } from '@/lib/firebase/admin'

export type IdentityStatus = 'verified' | 'pending' | 'changes_requested' | 'rejected' | 'none'

const PENDING_STATUSES = new Set(['pending', 'pending_review', 'in_review'])

export interface IdentityInputs {
  request: Record<string, any> | null
  user: Record<string, any> | null
  organizer: Record<string, any> | null
}

/** Pure decision, so it can be tested without Firestore. */
export function decideIdentityStatus({ request, user, organizer }: IdentityInputs): IdentityStatus {
  const status = String(request?.status || '').trim().toLowerCase()
  if (status === 'approved') {
    const revoked = user?.is_verified === false || organizer?.is_verified === false
    return revoked ? 'none' : 'verified'
  }
  if (PENDING_STATUSES.has(status)) return 'pending'
  if (status === 'changes_requested') return 'changes_requested'
  if (status === 'rejected') return 'rejected'
  return 'none'
}

/**
 * The organizer's verification request: doc id == uid, else (older/migrated
 * data) the first doc whose userId / user_id names them.
 */
export async function loadVerificationRequest(uid: string): Promise<Record<string, any> | null> {
  const byId = await adminDb.collection('verification_requests').doc(uid).get()
  if (byId.exists) return (byId.data() as Record<string, any>) || {}
  let byUserId: any
  let byUser_id: any
  try {
    ;[byUserId, byUser_id] = await Promise.all([
      adminDb.collection('verification_requests').where('userId', '==', uid).limit(1).get(),
      adminDb.collection('verification_requests').where('user_id', '==', uid).limit(1).get(),
    ])
  } catch (e: any) {
    // Fail closed: no readable request means no verified identity.
    console.warn('[kyc/identity] legacy request lookup failed', { message: e?.message })
    return null
  }
  const hit = (!byUserId.empty && byUserId.docs[0]) || (!byUser_id.empty && byUser_id.docs[0]) || null
  return hit ? ((hit.data() as Record<string, any>) || {}) : null
}

/**
 * Stripe has fully verified this organizer's CURRENT Connect account
 * (organizers/{id}/payoutProfiles/stripe_connect.stripeAccountStatus, server-
 * written by the account.updated webhook for the profile's current account
 * only). Haiti organizers have no Connect account, so this is always false for
 * them and Tikèm's own ID + selfie review stays their identity check. Fails closed.
 */
export async function isStripeVerified(organizerId: string): Promise<boolean> {
  if (!organizerId) return false
  try {
    const snap = await adminDb.collection('organizers').doc(organizerId).collection('payoutProfiles').doc('stripe_connect').get()
    const d = snap.exists ? (snap.data() as Record<string, any>) : null
    const st = d?.stripeAccountStatus
    return Boolean(
      d &&
        typeof d.stripeAccountId === 'string' &&
        d.stripeAccountId &&
        st &&
        st.accountId === d.stripeAccountId &&
        st.state === 'verified' &&
        st.chargesEnabled === true &&
        st.payoutsEnabled === true
    )
  } catch {
    return false
  }
}

/**
 * A Tikèm decision against this person that Stripe verification must not
 * override. The authoritative marker is `verification_revoked` on users /
 * organizers: server-only in firestore.rules and written by every admin
 * reject, changes-requested and un-verify (cleared only by an approval). The
 * request's own status/revocation are checked too, but the organizer can reset
 * or resubmit that request, so they are never the only guard.
 */
export function stripeBlocked(
  request: Record<string, any> | null,
  user: Record<string, any> | null,
  organizer: Record<string, any> | null
): boolean {
  const status = String(request?.status || '').toLowerCase()
  return (
    status === 'rejected' ||
    Boolean(request?.revocation) ||
    user?.verification_revoked === true ||
    organizer?.verification_revoked === true
  )
}

/**
 * Has Tikèm decided against this person's identity (rejected request, admin
 * un-verify)? Then Stripe verification does not count and they need Tikèm
 * review again. Reads fail open to "not blocked": the Stripe checks that
 * follow still gate the money.
 */
export async function identityBlockedByTikra(uid: string): Promise<boolean> {
  if (!uid) return false
  try {
    const [request, userSnap, orgSnap] = await Promise.all([
      loadVerificationRequest(uid),
      adminDb.collection('users').doc(uid).get(),
      adminDb.collection('organizers').doc(uid).get(),
    ])
    return stripeBlocked(
      request,
      userSnap.exists ? (userSnap.data() as Record<string, any>) : null,
      orgSnap.exists ? (orgSnap.data() as Record<string, any>) : null
    )
  } catch {
    return false
  }
}

/**
 * Internal accounts verified by Tikèm itself, with no ID documents (the App Store /
 * Play review demo organizer). `kyc_exemptions/{uid}` is server-only: Firestore
 * rules deny every client read and write, so only the Admin SDK can add one.
 * An exemption needs `active: true` and a `reason`; remove the doc to revoke it.
 */
export async function hasKycExemption(uid: string): Promise<boolean> {
  if (!uid) return false
  try {
    const snap = await adminDb.collection('kyc_exemptions').doc(uid).get()
    const d = snap.exists ? (snap.data() as Record<string, any>) : null
    return Boolean(d && d.active === true && typeof d.reason === 'string' && d.reason.trim())
  } catch {
    return false
  }
}

export async function getIdentityStatus(uid: string): Promise<IdentityStatus> {
  if (!uid) return 'none'
  const [request, userSnap, organizerSnap, exempt, stripeVerified] = await Promise.all([
    loadVerificationRequest(uid),
    adminDb.collection('users').doc(uid).get(),
    adminDb.collection('organizers').doc(uid).get(),
    hasKycExemption(uid),
    isStripeVerified(uid),
  ])
  if (exempt) return 'verified'
  const user = userSnap.exists ? (userSnap.data() as Record<string, any>) : null
  const organizer = organizerSnap.exists ? (organizerSnap.data() as Record<string, any>) : null
  // Stripe-verified counts (US, CA, FR), unless Tikèm decided against this
  // person. An account Stripe verified before this rule existed gets its badge
  // the first time anything asks (no webhook needed).
  if (stripeVerified && !stripeBlocked(request, user, organizer)) {
    if (user?.is_verified !== true) void markStripeVerified(uid)
    return 'verified'
  }
  return decideIdentityStatus({ request, user, organizer })
}

export async function isIdentityVerified(uid: string): Promise<boolean> {
  return (await getIdentityStatus(uid)) === 'verified'
}

/**
 * Is `path` a KYC upload owned by `uid`? Exactly `verification/{uid}/{file}`,
 * no URLs, no dot or empty segments, no backslashes. Used wherever a stored
 * document reference is trusted (submission, restart cleanup).
 */
export function isOwnedVerificationPath(path: unknown, uid: string): path is string {
  if (typeof path !== 'string' || !uid) return false
  if (path.length > 512) return false
  if (path.includes('\\') || /^[a-z]+:\/\//i.test(path)) return false
  const segments = path.split('/')
  if (segments.length !== 3) return false
  if (segments.some((s) => s === '' || s === '.' || s === '..')) return false
  return segments[0] === 'verification' && segments[1] === uid
}

/**
 * Stripe just reported this organizer's account fully verified: show the
 * verified badge (users / organizers / public_profiles is_verified) the way
 * an admin approval does, with verified_via 'stripe'. Skipped when Tikèm
 * decided against the person (stripeBlocked) or they are already verified.
 * Best effort: the identity gate reads Stripe's status directly anyway.
 */
export async function markStripeVerified(organizerId: string): Promise<boolean> {
  if (!organizerId) return false
  try {
    if (!(await isStripeVerified(organizerId))) return false
    const [request, userSnap, orgSnap] = await Promise.all([
      loadVerificationRequest(organizerId),
      adminDb.collection('users').doc(organizerId).get(),
      adminDb.collection('organizers').doc(organizerId).get(),
    ])
    const user = userSnap.exists ? (userSnap.data() as Record<string, any>) : null
    const org = orgSnap.exists ? (orgSnap.data() as Record<string, any>) : null
    if (stripeBlocked(request, user, org)) return false
    if (user?.is_verified === true) return false
    const nowIso = new Date().toISOString()
    const mirror = { is_verified: true, verification_status: 'approved', verified_via: 'stripe', updated_at: nowIso }
    const batch = adminDb.batch()
    batch.set(adminDb.collection('organizers').doc(organizerId), mirror, { merge: true })
    batch.set(adminDb.collection('users').doc(organizerId), mirror, { merge: true })
    batch.set(adminDb.collection('public_profiles').doc(organizerId), { is_verified: true }, { merge: true })
    await batch.commit()
    return true
  } catch (err: any) {
    console.error('[kyc/identity] markStripeVerified failed', { organizerId, message: err?.message })
    return false
  }
}
