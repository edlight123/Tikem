/**
 * Private events (audit 2026-11-26): the real firestore.rules in the emulator.
 *
 * Run from the repo root (needs Java 21+ and, once, the test SDK):
 *   npm i --no-save @firebase/rules-unit-testing
 *   firebase emulators:exec --only firestore --project demo-tikem \
 *     "node scripts/rules-tests/private-events.mjs firestore.rules"
 *
 * Covers: a stranger is denied a private event; the ticket holder, access-code
 * holder, staff, organizer, org team and admins are allowed; public events
 * (with or without the is_private field) stay readable; the app/web list
 * queries (feeds filtered on is_private == false, organizer dashboards on
 * organizer_id == uid, reads by id) are allowed, and an unfiltered public
 * list is refused.
 */
import { readFileSync } from 'node:fs'
import { initializeTestEnvironment, assertSucceeds, assertFails } from '@firebase/rules-unit-testing'
import { doc, getDoc, setDoc, getDocs, collection, query, where, documentId, limit, orderBy } from 'firebase/firestore'

const rulesPath = process.argv[2]
const env = await initializeTestEnvironment({
  projectId: 'demo-tikem',
  firestore: { rules: readFileSync(rulesPath, 'utf8'), host: '127.0.0.1', port: 8080 },
})

await env.withSecurityRulesDisabled(async (ctx) => {
  const db = ctx.firestore()
  const ev = (id, data) => setDoc(doc(db, 'events', id), { is_published: true, country: 'CA', category: 'community', title: id, start_datetime: new Date('2030-01-01'), ...data })
  await ev('pub', { organizer_id: 'org1', is_private: false })
  await ev('legacy', { organizer_id: 'org1' }) // no is_private field yet
  await ev('priv', { organizer_id: 'org1', is_private: true })
  await ev('privvis', { organizer_id: 'org1', visibility: 'private', is_private: true })
  await ev('tkpriv', { organizer_id: 'tkorg_x', is_private: true })
  await setDoc(doc(db, 'event_access', 'priv_holder'), { granted_at: new Date() })
  await setDoc(doc(db, 'events', 'priv', 'access_grants', 'coder'), { granted_at: new Date() })
  await setDoc(doc(db, 'events', 'priv', 'members', 'staffer'), { role: 'staff' })
  await setDoc(doc(db, 'users', 'boss'), { role: 'admin' })
  await setDoc(doc(db, 'users', 'stranger'), { role: 'attendee' })
  await setDoc(doc(db, 'organizers', 'tkorg_x', 'team', 'mgr'), { role: 'manager', status: 'active' })
  await setDoc(doc(db, 'organizers', 'org1', 'team', 'mgr1'), { role: 'manager', status: 'active' })
})

const as = (uid) => (uid ? env.authenticatedContext(uid) : env.unauthenticatedContext()).firestore()
let failures = 0
async function check(name, expectOk, fn) {
  try {
    await (expectOk ? assertSucceeds(fn()) : assertFails(fn()))
    console.log(`ok   ${name}`)
  } catch (e) {
    failures++
    console.log(`FAIL ${name}: ${e?.message?.split('\n')[0]}`)
  }
}
const evs = (db) => collection(db, 'events')

// Single-doc reads
await check('anon reads a public event', true, () => getDoc(doc(as(null), 'events', 'pub')))
await check('anon reads a legacy event with no is_private', true, () => getDoc(doc(as(null), 'events', 'legacy')))
await check('anon denied a private event', false, () => getDoc(doc(as(null), 'events', 'priv')))
await check('stranger denied a private event', false, () => getDoc(doc(as('stranger'), 'events', 'priv')))
await check('stranger denied a visibility-private event', false, () => getDoc(doc(as('stranger'), 'events', 'privvis')))
await check('ticket holder (event_access) reads it', true, () => getDoc(doc(as('holder'), 'events', 'priv')))
await check('access-code grant holder reads it', true, () => getDoc(doc(as('coder'), 'events', 'priv')))
await check('event staff reads it', true, () => getDoc(doc(as('staffer'), 'events', 'priv')))
await check('organizer reads it', true, () => getDoc(doc(as('org1'), 'events', 'priv')))
await check('org team manager reads it', true, () => getDoc(doc(as('mgr'), 'events', 'tkpriv')))
await check('platform admin reads it', true, () => getDoc(doc(as('boss'), 'events', 'priv')))
await check('holder reads own event_access pass', true, () => getDoc(doc(as('holder'), 'event_access', 'priv_holder')))
await check('stranger denied another pass', false, () => getDoc(doc(as('stranger'), 'event_access', 'priv_holder')))

// List queries
await check('a filtered feed returns no private event', true, async () => {
  const snap = await getDocs(query(evs(as(null)), where('is_published', '==', true), where('is_private', '==', false), where('country', '==', 'CA')))
  const ids = snap.docs.map((d) => d.id).sort()
  if (ids.join() !== 'pub') throw new Error(`unexpected results: ${ids}`)
  return snap
})
await check('a pass for another event does not open this one', false, () => getDoc(doc(as('holder'), 'events', 'tkpriv')))
await check('feed with is_private==false (anon)', true, () =>
  getDocs(query(evs(as(null)), where('is_published', '==', true), where('is_private', '==', false), where('country', '==', 'CA'), limit(50))))
await check('feed with range + order and is_private==false', true, () =>
  getDocs(query(evs(as(null)), where('is_published', '==', true), where('is_private', '==', false), where('country', '==', 'CA'), where('start_datetime', '>=', new Date('2020-01-01')), orderBy('start_datetime', 'asc'), limit(50))))
await check('feed WITHOUT the filter is rejected', false, () =>
  getDocs(query(evs(as(null)), where('is_published', '==', true), where('country', '==', 'CA'))))
await check('organizer lists own events (organizer_id == uid)', true, () =>
  getDocs(query(evs(as('org1')), where('organizer_id', '==', 'org1'))))
await check('organizer own events ordered', true, () =>
  getDocs(query(evs(as('org1')), where('organizer_id', '==', 'org1'), orderBy('title', 'desc'), limit(20))))
await check('team manager lists the org events', true, () =>
  getDocs(query(evs(as('mgr1')), where('organizer_id', '==', 'org1'))))
await check('stranger lists an org without the filter: rejected', false, () =>
  getDocs(query(evs(as('stranger')), where('organizer_id', '==', 'org1'))))
await check('stranger lists an org with the filter', true, () =>
  getDocs(query(evs(as('stranger')), where('organizer_id', '==', 'org1'), where('is_private', '==', false))))
await check('admin lists everything', true, () => getDocs(query(evs(as('boss')), limit(10))))
// Reads by id are judged per doc by the LIST rule, so a doc without the field
// is refused until scripts/backfill-is-private.mjs has run (the app then
// falls back to one get per id: lib/privateEvent getEventDocsByIds).
await check('documentId in [pub] (per-doc)', true, () =>
  getDocs(query(evs(as('stranger')), where(documentId(), 'in', ['pub']))))
await check('documentId in [pub, legacy] before the backfill: refused', false, () =>
  getDocs(query(evs(as('stranger')), where(documentId(), 'in', ['pub', 'legacy']))))
await check('documentId in [pub, priv] as stranger: rejected', false, () =>
  getDocs(query(evs(as('stranger')), where(documentId(), 'in', ['pub', 'priv']))))
await check('documentId in [pub, priv] as ticket holder', true, () =>
  getDocs(query(evs(as('holder')), where(documentId(), 'in', ['pub', 'priv']))))
await check('documentId == priv as holder', true, () =>
  getDocs(query(evs(as('holder')), where(documentId(), '==', 'priv'))))

await env.cleanup()
console.log(failures ? `${failures} FAILED` : 'ALL PASSED')
process.exit(failures ? 1 : 0)
