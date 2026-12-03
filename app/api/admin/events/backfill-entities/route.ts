/**
 * POST /api/admin/events/backfill-entities (admin with dev tools, or CRON_SECRET)
 *
 * Decodes HTML entities left in stored event text (TestFlight 2026-11-27:
 * "Virtual Ladies&#8217; Dua Nudba", an imported WordPress title). Importers
 * decode now (lib/text/entities); this cleans what was stored before. Fields:
 * title, description, venue_name, organizer_name.
 *
 * Body: { apply?: boolean (default false = dry run), startAfter?: string, limit?: number (<= 1000) }
 * Returns { dryRun, scanned, changed, samples, next }: repeat with
 * `startAfter: next` until null. A dry run writes nothing.
 *
 * Ported from Tikra f1341772 (Tikèm has no auto-drawn posters to redraw).
 */
import { NextRequest } from 'next/server'
import { FieldPath } from 'firebase-admin/firestore'
import { requireDevTools } from '@/lib/auth'
import { adminDb } from '@/lib/firebase/admin'
import { adminError, adminOk } from '@/lib/api/admin-response'
import { entityFixes } from '@/lib/text/entities'

export const dynamic = 'force-dynamic'
export const maxDuration = 300

export async function POST(request: NextRequest) {
  // An admin with dev tools, or a server job holding CRON_SECRET (like the other backfills).
  const cron = process.env.CRON_SECRET
  const viaCron = !!cron && request.headers.get('authorization') === `Bearer ${cron}`
  const { user, error } = viaCron ? { user: { id: 'cron' } as any, error: null } : await requireDevTools()
  if (error || !user) return adminError(error || 'Unauthorized', error === 'Not authenticated' ? 401 : 403)

  const body = await request.json().catch(() => ({} as any))
  const apply = body?.apply === true
  const limit = Math.min(1000, Math.max(1, Number(body?.limit) || 500))
  const startAfter = typeof body?.startAfter === 'string' && body.startAfter ? body.startAfter : null

  let q = adminDb.collection('events').orderBy(FieldPath.documentId()).limit(limit)
  if (startAfter) q = q.startAfter(startAfter)
  const snap = await q.get()

  let changed = 0
  const samples: Array<{ id: string; field: string; before: string; after: string }> = []
  let batch = adminDb.batch()
  let pending = 0
  for (const doc of snap.docs) {
    const data = doc.data() || {}
    const fixes = entityFixes(data)
    const fields = Object.keys(fixes)
    if (!fields.length) continue
    changed++
    if (samples.length < 25) {
      const f = fields[0]
      samples.push({ id: doc.id, field: f, before: String(data[f]).slice(0, 120), after: fixes[f].slice(0, 120) })
    }
    if (apply) {
      batch.update(doc.ref, fixes)
      if (++pending >= 400) {
        await batch.commit()
        batch = adminDb.batch()
        pending = 0
      }
    }
  }
  if (apply && pending) await batch.commit()

  const next = snap.size === limit ? snap.docs[snap.docs.length - 1].id : null
  return adminOk({ dryRun: !apply, scanned: snap.size, changed, samples, next })
}
