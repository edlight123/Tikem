/**
 * Stamp `is_private` (true/false) on every event that lacks it or has it
 * wrong, the same as scripts/backfill-is-private.mjs. Dev-tools admins, or a
 * server job holding CRON_SECRET (like the other backfills).
 *
 *   POST { dryRun: true, ... }  → what would change (always run this first)
 *   POST { dryRun: false, ... } → write it
 *
 * Public feeds will query `is_private == false` once the private-events rule
 * goes live (docs/pending/PRIVATE-EVENTS.md), and Firestore never matches a
 * document missing the field, so an unstamped event would drop out of them.
 * Pages through every event by document id; pass `startAfterId` from the
 * previous response's `next` until it is null.
 */
import { NextRequest } from 'next/server'
import { FieldPath } from 'firebase-admin/firestore'
import { requireDevTools } from '@/lib/auth'
import { adminDb } from '@/lib/firebase/admin'
import { adminError, adminOk } from '@/lib/api/admin-response'
import { logAdminAction } from '@/lib/admin/audit-log'
import { isPrivateEvent } from '@/lib/events/private-access'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 300

type BackfillRequest = {
  dryRun?: boolean
  /** Max documents to scan in this call (1–5000, default 500). */
  limit?: number
  /** Pagination cursor: the last document id the previous call scanned. */
  startAfterId?: string
}

export async function POST(request: NextRequest) {
  try {
    const cron = process.env.CRON_SECRET
    const viaCron = !!cron && request.headers.get('authorization') === `Bearer ${cron}`
    const { user, error } = viaCron ? { user: { id: 'cron', email: 'cron' } as any, error: null } : await requireDevTools()
    if (error || !user) {
      return adminError(error || 'Unauthorized', error === 'Not authenticated' ? 401 : 403)
    }

    const body = (await request.json().catch(() => ({}))) as BackfillRequest
    // Anything but an explicit false is a dry run: a write is never the default.
    const dryRun = body?.dryRun !== false
    const limit = Math.min(Math.max(Number(body?.limit || 500), 1), 5000)
    const startAfterId = String(body?.startAfterId || '').trim()

    let scanned = 0
    let stamped = 0
    let privateCount = 0
    let written = 0
    let lastId: string | null = startAfterId || null
    let exhausted = false

    // Firestore batches hold 500 writes; pages are the same size.
    while (scanned < limit) {
      const pageSize = Math.min(500, limit - scanned)
      let query = adminDb.collection('events').orderBy(FieldPath.documentId()).limit(pageSize)
      if (lastId) query = query.startAfter(lastId)
      const snap = await query.get()
      if (snap.empty) {
        exhausted = true
        break
      }
      const batch = adminDb.batch()
      let ops = 0
      for (const doc of snap.docs) {
        scanned += 1
        const d: any = doc.data() || {}
        const want = isPrivateEvent(d)
        if (want) privateCount += 1
        if (d.is_private === want) continue
        stamped += 1
        if (!dryRun) {
          batch.update(doc.ref, { is_private: want })
          ops += 1
        }
      }
      if (!dryRun && ops > 0) {
        await batch.commit()
        written += ops
      }
      lastId = snap.docs[snap.docs.length - 1].id
      if (snap.size < pageSize) {
        exhausted = true
        break
      }
    }

    await logAdminAction({
      action: 'admin.backfill',
      adminId: user.id,
      adminEmail: user.email || 'unknown',
      resourceType: 'events',
      details: { name: 'events.backfill-is-private', dryRun, limit, startAfterId: startAfterId || null, scanned, stamped, written },
    })

    return adminOk({
      dryRun,
      scanned,
      stamped,
      written,
      privateCount,
      next: exhausted ? null : lastId,
    })
  } catch (err: any) {
    console.error('Backfill is_private error:', err)
    return adminError('Internal server error', 500, err?.message || String(err))
  }
}
