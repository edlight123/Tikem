# Private events: read rule and filtered feeds held back (2026-12-03)

Ported from Tikra (f3f9d9b0, c5fca771, 03c48807). `private-events-rules.patch`
restricts reads of `is_private` events (or the legacy `visibility == 'private'`)
to the org team, the event's staff (`events/{id}/members`), access-code grant
holders (`events/{id}/access_grants`), ticket holders (`event_access/{eventId}_{uid}`)
and platform admins.

It is NOT applied: nothing in Tikèm creates private events yet, and every
installed app build runs public list queries WITHOUT `where('is_private', '==', false)`.
With the rule live, Firestore would refuse those queries and the app's feeds
would go empty.

What already shipped (safe without the rule):
- every event writer stamps `is_private` (web + app composers, the publish
  route, community publish/approve, Eventbrite sync, admin seeds);
- ticket issuance writes the `event_access` pass for private events
  (free claims, comps, Stripe); `/api/events/[id]/private-view` grants it on
  demand (MonCash/SogePay/PayPal/door sales, transfers);
- reads by id in the app fall back to one-by-one reads (`mobile/lib/privateEvent.ts`);
- series fan-out reads only the org's own events (web and app).

Rollout, in order:
1. Merge + deploy the web (writers stamp the field on new events).
2. Run the backfill: `POST /api/admin/events/backfill-is-private` with
   `{ "dryRun": true }`, then `{ "dryRun": false }`, continuing with
   `startAfterId` = `next` until it is null (or `scripts/backfill-is-private.mjs --apply`).
   Confirm every event has a boolean `is_private`.
3. Add `is_private` to the public list queries and the composite indexes they
   need (`is_published, is_private, country, start_datetime` and friends),
   deploy the indexes, and wait for them to build. Client list queries to
   filter (2026-12-03 inventory): mobile/lib/api/eventFeed.ts,
   mobile/screens/CategoryEventsScreen.tsx, mobile/screens/OccasionScreen.tsx,
   mobile/screens/OrganizerProfileScreen.tsx (fallback read),
   app/categories/CategoriesContent.tsx, lib/data/events.client.ts,
   app/profile/organizer/[organizerId]/page.tsx. Organizer-scoped reads
   (`organizer_id ==` the caller's own org) are allowed without the filter.
4. Ship the app update (OTA + a store build) with the filtered queries and wait
   until most users have it.
5. `git apply docs/pending/private-events-rules.patch`, un-skip the rule tests
   in `__tests__/private-events-rules.test.ts`, run
   `scripts/rules-tests/private-events.mjs` against the emulator, deploy rules.

Security follow-ups before step 5 (from Tikra's review):
- Writers must not overwrite an existing privacy decision on merge
  (Eventbrite sync, publish route): use `privateFlag({...stored, ...incoming})`
  or set only on create.
- The list rule must also exclude `visibility == 'private'` so the two fields can't drift.
- The `event_access` pass must be deleted on refund, cancel or transfer.
  (`/api/events/[id]/private-view` already counts only live tickets.)
