#!/usr/bin/env node
/**
 * One-off: make public_profiles/{uid}.is_verified match the server-owned
 * users/{uid}.is_verified.
 *
 * Before 2026-12-03 an admin approval (/api/admin/review-verification) and an
 * admin verify/un-verify (/api/admin/verify-organizer) wrote is_verified to
 * users/ and organizers/ but NOT to public_profiles, which other people's
 * screens read for the badge (app profile reads public_profiles directly). So
 * an organizer approved before then can show the badge only to themselves, and
 * someone un-verified can still show it to others.
 *
 * Touches ONLY public_profiles.is_verified, and only where it differs from
 * users.is_verified === true. Never writes users/ or organizers/.
 *
 * DRY RUN by default (prints what would change). Write with --apply:
 *   node scripts/backfill-public-verified.mjs
 *   node scripts/backfill-public-verified.mjs --apply
 *
 * Needs FIREBASE_SERVICE_ACCOUNT_KEY (service-account JSON), read from
 * .env.local if present.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { initializeApp, cert, getApps } from 'firebase-admin/app'
import { getFirestore } from 'firebase-admin/firestore'

try {
  const env = readFileSync(join(process.cwd(), '.env.local'), 'utf8')
  for (const line of env.split('\n')) {
    const m = line.match(/^\s*([A-Z0-9_]+)\s*=\s*(.*)\s*$/)
    if (m && !process.env[m[1]]) {
      let v = m[2].trim()
      if ((v.startsWith('"') && v.endsWith('"')) || (v.startsWith("'") && v.endsWith("'"))) v = v.slice(1, -1)
      process.env[m[1]] = v
    }
  }
} catch { /* no .env.local: rely on the real env */ }

const APPLY = process.argv.includes('--apply')

function initAdmin() {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT_KEY
  if (!raw) {
    console.error('Missing FIREBASE_SERVICE_ACCOUNT_KEY (service-account JSON).')
    process.exit(1)
  }
  if (!getApps().length) initializeApp({ credential: cert(JSON.parse(raw)) })
  return getFirestore()
}

async function main() {
  const db = initAdmin()
  console.log(`[public-verified] ${APPLY ? 'APPLY' : 'DRY RUN (pass --apply to write)'}`)

  const [usersSnap, publicSnap] = await Promise.all([
    db.collection('users').get(),
    db.collection('public_profiles').get(),
  ])
  const publicVerified = new Map(publicSnap.docs.map((d) => [d.id, d.data()?.is_verified === true]))

  const changes = []
  for (const u of usersSnap.docs) {
    const truth = u.data()?.is_verified === true
    const shown = publicVerified.get(u.id) === true
    if (truth !== shown) changes.push({ uid: u.id, is_verified: truth })
  }

  for (const c of changes) {
    console.log(`  public_profiles/${c.uid}: is_verified -> ${c.is_verified}`)
  }
  console.log(`[public-verified] ${changes.length} to change (${changes.filter((c) => c.is_verified).length} gain the badge, ${changes.filter((c) => !c.is_verified).length} lose it)`)

  if (APPLY && changes.length) {
    for (let i = 0; i < changes.length; i += 400) {
      const batch = db.batch()
      for (const c of changes.slice(i, i + 400)) {
        batch.set(db.collection('public_profiles').doc(c.uid), { is_verified: c.is_verified }, { merge: true })
      }
      await batch.commit()
    }
    console.log('[public-verified] written')
  }
  process.exit(0)
}

main().catch((err) => {
  console.error('[public-verified] failed:', err)
  process.exit(1)
})
