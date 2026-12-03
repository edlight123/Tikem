#!/usr/bin/env node
/**
 * Stamp `is_private` (a boolean) on every event doc.
 *
 * firestore.rules hides private events (is_private == true, or the legacy
 * visibility == 'private') from everyone but their team, staff, admins and
 * people holding access, and refuses any public list query that does not
 * filter `where('is_private', '==', false)`. Firestore never matches a doc
 * that lacks the field, so every event must carry it BEFORE those rules and
 * the filtered app/web queries go live, or public events vanish from feeds.
 *
 * Order of rollout (see the report for 2026-11-26):
 *   1. deploy the web (writers stamp the field on new events);
 *   2. run this with --apply;
 *   3. deploy firestore indexes, wait for them to build;
 *   4. ship the app update (OTA) with the filtered queries;
 *   5. deploy firestore rules.
 *
 * Usage:
 *   FIREBASE_SERVICE_ACCOUNT_KEY='{...}' node scripts/backfill-is-private.mjs          # dry run
 *   FIREBASE_SERVICE_ACCOUNT_KEY='{...}' node scripts/backfill-is-private.mjs --apply  # write
 */
import admin from 'firebase-admin'

if (!admin.apps.length) {
  const serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT_KEY || '{}')
  admin.initializeApp({ credential: admin.credential.cert(serviceAccount) })
}
const db = admin.firestore()
const apply = process.argv.includes('--apply')

const isPrivate = (d) => d?.is_private === true || d?.visibility === 'private'

let scanned = 0
let stamped = 0
let privateCount = 0
let last = null
for (;;) {
  let q = db.collection('events').orderBy(admin.firestore.FieldPath.documentId()).limit(400)
  if (last) q = q.startAfter(last)
  const snap = await q.get()
  if (snap.empty) break
  const batch = db.batch()
  let writes = 0
  for (const doc of snap.docs) {
    scanned++
    const d = doc.data() || {}
    const want = isPrivate(d)
    if (want) privateCount++
    if (d.is_private === want) continue
    stamped++
    if (apply) {
      batch.update(doc.ref, { is_private: want })
      writes++
    }
  }
  if (writes) await batch.commit()
  last = snap.docs[snap.docs.length - 1]
}

console.log(
  `${apply ? 'Stamped' : 'Would stamp'} ${stamped} of ${scanned} events (${privateCount} private).` +
    (apply ? '' : ' Run with --apply to write.')
)
